# 12. NAS

The **NAS** page shows the state of network storage: pool health, usage, disks (state, errors,
temperature) and alerts reported by the NAS itself. Adding and editing require the “Managing NAS
devices” permission.

## Data sources

| Source | How it is read |
|---|---|
| **TrueNAS Core (REST API)** | REST API (`/api/v2.0`) with an API key; SSH on the NAS does not have to be on |
| **Synology (SNMP)** | SNMP v2c or v3 (Synology MIB); no account on the NAS is needed |
| **QNAP (SNMP)** | SNMP v2c or v3 (QNAP MIB, QTS 5); no account on the NAS is needed |

TrueNAS SCALE turns off the REST API from version 25.04, so a separate source is coming for it.

## Adding a NAS

First create an API key on TrueNAS: the settings icon at the top right → **API Keys → Add**. Copy the
key right away, because it is shown only once.

Then NAS → **Add NAS**:
- **Name**, Location, Description.
- **Scheme, address and port** of the NAS (https, port 443 by default).
- **API key.** When editing, an empty field means the existing key is kept.
- **Verify TLS certificate** — off by default, because TrueNAS most often has a self-signed
  certificate.
- **Refresh interval** — 60 s by default.
- **Thresholds:** pool usage (%) and disk temperature (°C). An empty field means the global threshold
  (80 % and 50 °C), and 0 means that value is not monitored.
- **Email for warnings** — turns off only the warning emails of that NAS (see “Notifications”).
- **History retention:** detailed data for 72 hours, then hourly averages for 365 days.

The **Test connection** button checks the address and the key before saving and shows the version,
the pools and the number of disks.

### Synology

On the Synology, turn on SNMP: Control Panel → **Terminal & SNMP** → **SNMP** tab → SNMP service,
SNMPv1/v2c with a community (or SNMPv3). If the DSM firewall is on, allow UDP 161 from the Server
Manager address. In the form choose **Synology (SNMP)**, enter the address (port 161) and the
community, or the v3 user and passwords.

Differences in the display compared to TrueNAS:
- instead of pools, the **volumes and storage pools** from DSM are shown;
- usage is checked only for **volumes** — a storage pool is always almost full because it is entirely
  assigned to a volume, and that is normal;
- SNMP does not say which disk is in which pool, so the disk **role** is shown instead of the pool
  (data, hotspare); a hot spare disk is fine even though DSM lists it as “Not Initialized”;
- instead of R/W/C errors, **bad sectors** and the number of retries are shown;
- with the system, the model, serial number, system temperature and the **Update available** label
  are shown when DSM has a new version (display only, not a warning).

### QNAP

On the QNAP, turn on SNMP: Control Panel → **Network & File Services → SNMP** → Enable SNMP service,
version v1/v2 with a community (or SNMPv3). In the form choose **QNAP (SNMP)**, enter the address
(port 161) and the community, or the v3 user and passwords.

Differences in the display:
- **volumes and RAID groups** are shown; usage is checked only for volumes (a RAID group is entirely
  assigned to volumes);
- with a disk, the SMART state, temperature, serial number and the **global spare** role are shown;
  disks in an expansion (QNAP TR/TL) have the enclosure model in front of their name;
- with the system, the model, serial number, firmware version, CPU and system temperatures and the
  **Update available** label are shown when QTS has new firmware (display only);
- QNAP does not provide load through SNMP, so that column stays empty.

Older QTS (4.2 and similar) has a smaller set of data: volumes are shown (which are also the RAID
there, e.g. “Mirror Disk Volume”), disks with SMART state and temperature, CPU and system
temperatures, version and uptime. There are no serial numbers, power supply states or the update
label. A degraded volume is an urgent problem here too.

## List

Columns: Name, Source (address and version), Status (with the reason and the **Pool** label when there
is a pool problem), Pools (state and usage), Disks (number, highest temperature, number of disks with
a problem), Load / uptime.

Clicking a NAS opens the details, the same for all sources. Data the source does not provide is
shown as “—”:
- **system:** Version, Model, Hostname, Serial, CPU, RAM, Uptime, CPU temp., System temp., Update
  (available / none);
- **Storage:** Name, Kind (pool, volume, RAID group), State, Layout, Size, Used, Usage, Last scrub —
  for a pool or RAID group entirely assigned to volumes it says “assigned to volumes”;
- **Disks:** Disk, Model, Serial, Size, Membership (pool or role, e.g. hot spare), State, Errors (as
  the source provides them: R/W/C, bad sectors…), Temperature;
- active alerts from the NAS.

<!-- TN_USABLE_V1 -->
For TrueNAS, pool size, used space and usage are **usable space**, the same as in the TrueNAS GUI
(Storage → Pools: Used / Available) — parity space is not counted. The usage threshold applies to
the same percentage.

Sizes on the NAS page are in binary units (GiB, TiB — 1 TiB = 1024⁴ bytes), as in the NAS GUI.
That is why a disk sold as 8 TB shows as 7.28 TiB (NAS_IEC_V1).

## Statuses

| Status | Meaning |
|---|---|
| **Online** | The NAS responds and everything is fine |
| **Warning** | A pool problem, errors on a disk or during a scrub, usage or temperature over the threshold, or an active alert from the NAS of level WARNING or higher. For Synology also: a volume being repaired/synchronized, a disk with health Warning/Critical, bad sectors, a faulty system/power supply/fan. For QNAP also: a RAID being rebuilt/synchronized, a disk with SMART Warning, a faulty fan or power supply, CPU at 80 °C or more. The reason is shown next to the status |
| **Offline** | The API does not respond (NAS turned off, wrong address or key) |

A **pool problem** is a pool that is not ONLINE (e.g. DEGRADED) or a disk in a pool that is not ONLINE
(FAULTED, REMOVED…). For Synology: a volume or storage pool Degraded/Crashed, and a disk Crashed,
“System Partition Failed” or with health **Failing**. For QNAP: a RAID Degraded/Failed/Not active, a
volume in error (Error, Unmounted, Read only) and a disk with SMART **Abnormal** or **Error**. It is
also marked with a separate red **Pool** badge.

Temperature has a hysteresis of 2 °C, and usage of 1 %: a warning is cleared only when the value
drops slightly below the threshold, so that emails do not arrive back and forth.

Disk errors (R/W/C) are counted until they are cleared on the NAS (`zpool clear`), so the warning
lasts until then.

## Notifications

- A **pool problem** sends an email **immediately**, outside the summary email, and **once** for every
  new problem: if a volume is already degraded and another disk starts failing, one more email
  arrives, only for that disk. While the same problems last, no new emails arrive. When all of them
  are fixed, one recovery email arrives.
- A **new alert from the NAS** of level WARNING or higher (e.g. a failed replication, an unplanned
  restart) is written to the Logs and goes in the summary email. Alerts that already existed on the
  NAS when it was added are not sent. INFO alerts (successful replications and the like) are ignored.
- Warning, offline and recovery go in the tenant's summary email, as for servers.

Which notifications are sent is set per tenant on the **Alerts** page (group “NAS”).

## History

In the opened NAS row, below the tables, there is a **History** section with a period selector
(**24 h / 7 d / 30 d / 90 d**):
- **Usage** — one line for each volume or pool that has usage;
- **Temperature** — the hottest disk, and where the source provides them also CPU and system
  (Synology, QNAP);
- **Load** — only when the source provides it (TrueNAS, Synology).

For longer periods the peak in each time slot is shown (highest usage, highest temperature), so that
short spikes are not lost. The time axis always covers the whole selected period — if the NAS does
not have that much history, the curve starts at the first measurement and the left part stays empty.
How far back the history goes depends on the data retention settings for that NAS (by default 72 h in
detail, then aggregated for 365 days).

## NAS in a rack

A monitored NAS can be placed in a rack (**Infrastructure → Sites & racks → Add to rack → From
monitoring**, group “NAS”) or an existing item in a rack can be linked to it (**Edit → Linked to
monitoring**). The status lamp on the panel then follows the state of the NAS. A disk expansion (e.g.
Synology RX) is added as a separate item with the expansion model and linked to the NAS through the
**Linked to** field; its lamp follows the state of the NAS.

## Common situations

**A Synology is Offline with “No SNMP response”.** SNMP is not on in DSM, the community is not correct
or the DSM firewall does not let UDP 161 through.

**A NAS is Offline with “The API key was rejected (401)”.** The key was deleted or entered wrongly;
create a new one on TrueNAS and enter it when editing the NAS.

**An alert is still shown even though it is resolved.** Active alerts come from the NAS itself. When
TrueNAS removes it or you dismiss it in TrueNAS, it disappears here too.

**The temperature column is empty.** Some disks (or disks in standby) do not report their
temperature.

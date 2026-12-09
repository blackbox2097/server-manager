# 3. Network devices

The **Network devices** page is for monitoring routers, switches, access points and other network
equipment through SNMP. Adding, editing and the web interface require the “Managing network devices”
permission.

## Preparing the device

On the device, turn on SNMP and allow access from the address of the Server Manager server:
- **SNMP v2c** — community string (read-only is enough)
- **SNMP v3** — a user, with authentication and encryption as needed

Server Manager only reads data from the device. It does not change the device configuration.

## Adding a device

Network devices → **Add device**.

**Basics**
- **Name**, **IP address**, Description.
- **Device type:** Router, Switch, Access Point, Other.
- **Vendor**, **Model** (optional) — for the overview; the model is also used in the rack module.
- **Location** (optional) — devices in the list are grouped by location.

**Web interface**
- Scheme: **Automatic** (HTTPS first, then HTTP), HTTPS or HTTP.
- **Web port** (optional) — when the device does not have its web interface on the standard port
  (443 / 80).

**SNMP configuration**
- **Port** (161 by default) and **Version** (v2c or v3).
- v2c: **Community string**.
- v3: **User**, **Security level** (noAuthNoPriv, authNoPriv, authPriv), **Auth protocol** (SHA, MD5,
  SHA256, SHA384, SHA512) and password, **Priv protocol** (AES128, AES192, AES256, DES, 3DES) and
  password. When the device supports it, choose SHA256+ and AES.

**Monitoring**
- **Refresh interval** — how often reachability is checked (60 s by default). Interfaces are read
  less often, every 5 minutes.
- **History retention:** detailed data is kept for 72 hours (Raw retention), and then summarized into
  one-hour averages (Rollup bucket) that are kept for 90 days (Rollup retention). The default values
  suit most cases.
- **Email for warnings (port errors)** — when it is off, warnings are still shown in the
  application, but are not sent by email. Emails for offline and recovery follow the tenant settings.

After saving, the **Test** button checks SNMP access right away.

## Device list

Columns: Device (name, IP address, type, vendor), Status, Uptime, number of Interfaces, Interval,
actions (test, web interface, edit, delete).

Clicking a device opens its details:
- the device description (`sysDescr`)
- interfaces with their state (Up / Down), link speed (only for active ports), MAC address, errors
  and discarded packets (discards)

Search, the status filter and CSV export are at the top right.

## Per-port warnings

A network device goes into **Warning** when a port has a problem:

| Label on the port | When it appears | When it disappears |
|---|---|---|
| **errors** (red) | Errors on the port in at least 2 of the last 3 measurements (15 min) | After 3 consecutive measurements without errors |
| **discards** (yellow) | On average 100 or more discarded packets per minute in the last 15 min | When the average falls below 50 per minute |

- Next to the port, the numbers from the last measurement and the total for 15 minutes are shown.
- Errors are most often a sign of a bad cable, a bad connector or a duplex mismatch.
- Only physical Ethernet ports are monitored. Wireless, bridge and virtual interfaces and ports the
  administrator turned off are not monitored.
- **Only the warning for errors is sent by email**, and only if “Email for warnings” is on for the
  device. Discards only change the status in the application.

## Web interface

The globe button opens the device's web interface in a new tab, **through Server Manager**. The
user's computer does not need access to the device's network (e.g. when the device is at a remote
site reachable only by Server Manager). The same applies to the server web interface.

- Server Manager assigns a separate port (from the range 20000–20100), so the address in the tab
  looks like `http://<server-manager>:20017/`.
- Access is valid only for the user who opened it and only from their computer (IP address).
- Access expires after 15 minutes of inactivity, and at the latest after 8 hours. Then the page “Web
  interface not available” is shown; open it again from Server Manager.
- Devices with an https interface are opened through an https port of Server Manager. So that the
  browser does not show a certificate warning, import the Server Manager CA certificate once: user
  menu → “CA certificate for web interfaces” (instructions are in the same window). Without it, the
  warning can be skipped through “Advanced”.
- If the tab does not open, the browser has blocked the popup: allow popup windows for the Server
  Manager address.
- You log in to the device with its own username and password, as usual.
- Opening a web interface is written to the logs.

## Common situations

**The device is offline, but it is running.** Most often: a wrong community string or v3 details,
SNMP is not on or does not allow the Server Manager address, or a firewall blocks UDP port 161. The
**Test** button shows the error.

**“No interfaces — the device has not been polled successfully yet”.** The device has just been
added or SNMP does not respond. Interfaces are read every 5 minutes, so after adding they show up
with a small delay.

**A port keeps the “errors” label.** Check or replace the cable and check that both sides have the
same speed and duplex. If the problem is known and cannot be solved right away, turn off the warning
email for that device.

**The web interface opens, but some page of the device does not work.** Tell the Server Manager
administrator the device name and the page. Some devices have peculiarities that need to be set up
on the Server Manager side.

# 1. First steps

## Login

The application opens in a browser at the address of the server it is installed on (e.g.
`http://192.168.1.10`). You log in with a username and a password.

- After **5 failed attempts within 15 minutes**, login for that username is blocked for 15 minutes.
- You stay logged in until you log out, at most 30 days from login.
- The password is changed in the user menu (top right) → “Change password”.
- After installation there is only the `superadmin` account with the password `ChangeMe123!`. Change
  the password right away.

## Language

The interface is available in **English** (default) and **Serbian**. The language is chosen in the
user menu (EN / SR) or on the login page. It is saved per user, so it applies on every computer. The
superadmin can also set the language of an operator (Admin → Operators).

- The date and time format is the same in both languages (`9. 12. 2026. 14:05`); only the names of
  days and months follow the language.
- Error messages, warning reasons (e.g. “CPU 95% (threshold 90%)”) and patching diagnoses are shown
  in the language of the user, also for older records.
- Emails are sent in the language chosen for each recipient (chapter “Alerts, emails and logs”).

## Tenants

A tenant is one client or one unit (a company, a site). Servers, network devices, UPS devices, NAS
devices, scripts, schedules and email recipients belong to a tenant.

- The active tenant is chosen at the top of the page. Almost all pages show data only for the
  selected tenant; changing the tenant refreshes the page right away.
- The Dashboard is the exception: it shows all tenants the user has access to.
- Tenants are created by the superadmin (Admin → Tenants). Every tenant has a color, shown as a dot
  next to its name.

## Dashboard

The Dashboard gives an overview of the state across all available tenants.

- **Status rows:** one row each for servers, network devices, UPS devices and NAS devices, with the
  number of devices per status (online, warning, offline). Clicking a number opens the list of those
  devices.
- **Servers with problems** and **Network devices with problems:** only devices that are currently
  in warning or offline, grouped by tenant. Clicking a row opens that tenant.
- **Hiding problems:** the hide button removes a device from the list only for you. The device shows
  up again on the next status change.
- **Recent executions** of scripts and **Recent activity** (from the audit log).
- The load of the Server Manager server itself (CPU and RAM).

## Statuses

| Status | Meaning |
|---|---|
| **Online** | The device responds and everything is within limits |
| **Warning** | The device responds, but something is wrong: a server is over the CPU, RAM or disk threshold; a network device has port errors; a UPS is in a warning state; a NAS has a problem with a pool, a disk, usage or temperature. The reason is shown next to the status |
| **Offline** | The device does not respond, or logging in to it fails |
| **Unknown** | The device has just been added and has not been checked yet |

A status does not change at the first sign of a problem. A change is confirmed only when it repeats
in two consecutive checks, so that a short hiccup does not cause false alerts. That is why a device
going down shows in the application with a delay of one to two check intervals (30 s by default for
servers).

Every confirmed status change:
- is written to the logs
- is sent by email, in the tenant's summary email (see the chapter “Alerts, emails and logs”)
- can trigger an automation rule

## Working with lists

All lists have the same layout:

- The title and the number of items are at the top left. When a filter is on, the number reads
  “X of Y”.
- Filters, search and the add button are at the top right.
- Clicking a column header sorts the list; a second click reverses the order.
- The column width is changed by dragging the right edge of its header; a double click on the edge
  narrows it to the smallest width the content fits in. A column cannot be narrower than its widest
  content. Widths are remembered in the browser; the button with the columns icon (in the bar above
  the list or in the header of the last column) restores the defaults.
- Actions for each item are icons at the end of the row; a description shows when the pointer rests
  on the icon.
- Deleting always asks for confirmation.
- Device state data refreshes by itself, without reloading the page.

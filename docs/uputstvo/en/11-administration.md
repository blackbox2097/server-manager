# 11. Administration

The admin part is visible only to the **superadmin**. It contains Tenants, Operators, SMTP, Logs of
all tenants and Backup. Device models are in the Infrastructure menu, also only for the superadmin.

## Tenants

Admin → **Tenants → New tenant**:
- **Name**, **Slug** (a short name for addresses, only lowercase letters, digits and hyphens, e.g.
  `acme-corp`), **Description**.
- **Color** — a dot next to the tenant name in the selector and in lists, for easier distinction.

The list shows the number of servers and operators per tenant. A deleted tenant becomes inactive and
is no longer shown; its data stays in the database.

The tenant's email settings (recipients, switches) are on the **Alerts** page when that tenant is
selected (chapter 9).

## Operators

Admin → **Operators → New operator**:
- **Username** (required), **Full name**, **Email**, interface **Language** (the operator can later
  change it themselves in the user menu).
- **Password** — at least 10 characters.
- **Tenants and permissions** — for every tenant the operator should see, the permissions are turned
  on (table in the manual contents, “Who sees what”). Without an assigned tenant the operator sees
  nothing after logging in.

Other:
- **Change password** (icon in the list) — the superadmin sets a new password for the operator.
- The list shows the assigned tenants, the status and the last login.
- A deleted operator becomes inactive and cannot log in; their actions stay in the logs.

All operators use a local account (username and password in the application). Login through LDAP /
Active Directory is not supported yet.

The superadmin account is not created through this page; there is one, created at installation.

## SMTP

Admin → **SMTP** — the server through which the application sends all emails (alerts, reports). The
setting is shared by all tenants.

- **SMTP host**, **Port**, **Username** and password (empty when editing = the old one is kept).
- **Send from (email)** and **Send as (name)** — the sender's address and name.
- **Use TLS** (recommended, port 587).
- **Test sending** — enter your address and send a test email to check the setting. The test email
  is in the language of your interface.

## Logs (all tenants)

The same as the Logs page (chapter 9), but for all tenants together. Events that do not belong to
any tenant are also here (e.g. sign-ins and changes of operators).

## Backup

Admin → **Backup** — manual creation and restoring of the whole database.

**Backup password.** Before the first backup, set a backup password (at least 12 characters; your
account password is also required). The backup also contains the key that encrypts the server
passwords, protected by this password. Without it the backup could not be restored on another
installation. Changing the password applies to new backups; old ones stay protected by the password
that was valid then. **Keep the backup password in a safe place outside the application.**

**Creating:** **Create backup now**. The backup appears in the list, from where it can be
**downloaded** or deleted. It is recommended to download backups regularly and keep them outside the
server.

Labels in the list:
- a backup with the database and the key (normal)
- a backup created with a different key — restore asks for the backup password from that time
- old format — database only, without the key

**Restoring:**
1. For a backup from another server or downloaded earlier: **Upload backup file**.
2. The restore icon next to the backup in the list.
3. Enter the backup password from the time the backup was created.
4. Review what is currently in the database (tenants, servers, users…) — all of it will be replaced.
5. Type `RESTORE` and confirm.

A restore **deletes all current data**. While it runs, the application is locked for all users and
shows the progress (in the language of each user's interface). If the restore fails, the state from
before the restore is returned automatically.

A restore also works on a new installation (e.g. moving to another server): install the application,
log in as superadmin and restore the backup.

## Device models

Infrastructure → **Device models** (superadmin only):
- **Library** — all models with the look of the front panel, a filter by type and search.
- **Recognition** — which model the application recognized for each monitored network device
  (through SNMP data). A click shows the panel with the current port states, so you can see whether
  the port layout in the model matches the real device.

Models are added as definitions in the application code (`backend/app/device_models/`). When a
device has no matching model, tell the application administrator, with the device model and a
picture of the front panel. Model names in the library are written as the model definitions have
them (some passive models have Serbian names).

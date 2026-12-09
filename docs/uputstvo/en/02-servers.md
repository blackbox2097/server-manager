# 2. Servers

The **Servers** menu has three pages: Server list, Monitoring and SSH keys. Adding and editing
servers requires the “Managing servers” permission.

## Server types

| OS type | How it is monitored |
|---|---|
| Linux | SSH (password, key or both) |
| Windows | SSH (OpenSSH Server on Windows); WinRM as a fallback |
| Hyper-V (hypervisor) | Like Windows, plus the list of VMs from the host |
| Proxmox (hypervisor) | Proxmox API (API token), plus the list of VMs and LXC containers |
| ESXi (hypervisor) | ESXi API (user and password), plus the list of VMs |

A Docker host is not a separate type: it is a Linux server with the “Docker host” option turned on.

Proxmox and ESXi are supported as a single host. A Proxmox cluster or a vCenter with several hosts
returns a clear error; a separate entry is added for each host.

## Adding a server

Server list → **Add server**. The form has two columns.

**Basics**
- **Name**, **IP address** (required), Hostname, OS name, Description.
- **OS type** — determines which fields are shown in the rest of the form.
- **Environment** (Production / Staging / Dev) and **Tags** (comma separated) are for organizing and
  searching.
- **Refresh interval (s)** — how often the server is checked. Empty = 30 s, at least 10 s.
- **Hypervisor VM link** — if the server is a virtual machine on a hypervisor that is also in the
  application, choose that VM here. The server then shows the hypervisor label in the list, and if
  the hypervisor goes down, the email shows its VM servers under it.

**Warning thresholds (%)** for CPU, RAM and disk
- Empty = the global threshold (90 %); `0` = that metric is not monitored.
- The disk is checked on all partitions.
- A CPU warning is raised only after 3 consecutive measurements above the threshold, so that a short
  spike does not cause an alert.
- **Email for warnings** — when it is off, warnings (threshold exceeded) are still shown in the
  application, but are not sent by email. Emails for offline and recovery follow the tenant settings.
  In the server list this is marked with an icon next to the status.

**Access (Linux, Windows, Hyper-V)**
- **Port** and **User**.
- **Auth type:** SSH key, Password or Key + password. The key is chosen from the tenant's SSH keys.
- **Sudo password** (optional, Linux) — needed for scripts and operations that require root
  privileges (patching, cancelling scripts, `docker ps` if the user is not in the docker group).
- **Connection method** (Windows, Hyper-V):
  - **Auto** (recommended) — SSH, and if the SSH connection fails, WinRM
  - **SSH only**
  - **WinRM only** (Windows only)
- **WinRM configuration** — port, local or domain account (`DOMAIN\user`), HTTP (5985) or HTTPS
  (5986), password. Without a saved password the WinRM fallback does not work.

**API access (Proxmox, ESXi)**
- **API host** and **Port** (Proxmox 8006, ESXi 443).
- Proxmox: **Token ID** (`user@realm!name`, e.g. `root@pam!servermanager`) and the token secret. The
  token is created in Proxmox: Datacenter → Permissions → API Tokens.
- ESXi: user and password.

**Docker host** (Linux) — containers are shown in a separate section (see “VMs and containers”).

**Web interface**
- **Server** — scheme (HTTP/HTTPS) and port of the server's own web interface. Proxmox and ESXi
  always have the web interface button; other servers only when a port or a scheme is set here.
- **iLO / iDRAC / IPMI IP** — the address of the remote management card, with scheme and port.

**Patching** — “applying updates is approved by a superadmin”: anyone with the server permission can
start a check, and applying waits for approval (see the chapter “Patching”).

Passwords and secrets are not shown when editing. An empty field means the old value is kept.

## Server list

Columns: Server (name and labels), Status, CPU, RAM, Disk, Uptime, Network, Processes, Connection,
actions.

- **Labels next to the name:** hypervisor type (Proxmox, Hyper-V, ESXi), Docker, the virtualization
  the server runs on and, if the server is linked, the name of the hypervisor.
- **Disk** shows the system disk (`/` or `C:`). When the pointer rests on the disk, all partitions
  are shown, and a red triangle marks that another disk is over 90 %.
- **Processes** — clicking the number opens the process list with CPU % and RAM %.
- **Connection** — the **Test** button checks access to the server. The **fallback** label means SSH
  does not work, so the server is currently monitored through WinRM. Check the OpenSSH service on the
  server.
- **Actions:** terminal, restart, web interface (globe), list of VMs/containers, edit, delete.
- **Search and the status filter** are at the top right, as is exporting the list to CSV.

### Restarting a server

A restart asks for confirmation. It breaks all connections and processes on the server, and the
server is unavailable for a few minutes. The restart is written to the logs.

### Deleting a server

Deleting is permanent: the server, its metrics and history are deleted. The server can always be
added again, but the history does not come back.

## Monitoring

The **Monitoring** page shows the current metrics of the tenant's servers (they refresh by themselves)
and, for the selected server, charts: CPU, RAM and disk in percent, and the network (download and
upload).

Every chart has a period selector in the top right corner: **30 min / 24 h / 72 h**. The time axis
always covers the whole selected period; if the server does not have that much history (e.g. it has
just been added), the curve starts only at the first measurement and the left part stays empty. For
longer periods the average per time slot is shown (at most ~300 points). The charts refresh by
themselves (30 min every minute, longer periods every 5 minutes) and right after a manual refresh of
the server.

## Terminal

The terminal icon opens an interactive SSH terminal in the browser. It works the same for Linux and
Windows (on Windows with OpenSSH Server). Opening a terminal is written to the logs.

## Server web interface

The globe opens the server's web interface (e.g. Proxmox, ESXi, iLO) in a new tab, through Server
Manager. The user's computer does not need access to the server's network. Details are in the chapter
“Network devices”, section “Web interface”; the same applies to servers.

## VMs and containers

For hypervisors and Docker hosts, an icon in the list opens the list of VMs or containers. The
application reads VMs and containers from the host every 5 minutes; the “Refresh” button only
reloads the list with the last state that was read.

- **Add as server** — creates a new server entry with the name, IP address and OS type filled in.
  What remains is to enter the access details.
- The link label shows that the VM is linked to a server entry (“Hypervisor VM link”).
- The guest IP addresses and OS depend on an agent in the guest: Proxmox guest agent, VMware Tools,
  and for a Linux guest on Hyper-V the integration services (`scripts/setup-hyperv-guest.sh`).

**Docker containers** are grouped by stack (Compose project), with the image, state, IP address and
ports on the host.

- Monitoring is **off** until it is turned on.
- It is turned on for a whole stack (button in the stack header) or for a single container. A
  container can be turned off even when its stack is on.
- For monitored containers, alerts arrive when a container stops, is not healthy or restarts, and
  when it recovers. The same switches and the same summary email apply as for servers.

## SSH keys

The **SSH keys** page stores the tenant's private keys, which are then chosen in the server form.

- **New SSH key:** name, type (ED25519, RSA, ECDSA), private key (the content of the `.pem` /
  `id_ed25519` file) and, optionally, the public key for showing the fingerprint.
- The key is stored encrypted in the database and is not shown again.
- Managing keys requires the “SSH keys” permission.

**Switching from a password to a key (Linux).** When editing a server that uses a password, there is
a button “Generate an SSH key automatically and switch from the password”. The application creates a
new key, installs it on the server and checks that logging in with the key works; only then does it
delete the password. If the check fails, the server stays on the password.

## Common situations

**The server is offline, but it is running.** The error message is shown next to the status in the
list. The most common causes:
- the user's password or key has changed
- the SSH service is not running or the port is blocked by a firewall
- Server Manager cannot reach the server's network (route, VPN)

The **Test** button repeats the check and shows the error right away.

**A Windows server has the “fallback” label.** SSH on the server does not work, so WinRM is used.
Monitoring works, but check OpenSSH Server (the `sshd` service). The label disappears by itself when
SSH works again.

**A server keeps going in and out of warning.** The value is around the threshold. The threshold for
that server can be raised in the form, or the warning email for that server can be turned off.

**No VMs in the hypervisor list.** The list is read from the host every 5 minutes, so a new
hypervisor can be empty until the first synchronization. If it stays empty, for Proxmox check the
permissions of the API token.

**`docker ps` does not work.** The user is not in the `docker` group, and the sudo password is not
set in the server form.

# 6. Patching

The **Operations → Patching** page is for checking and installing operating system updates on
servers. It requires the “Managing servers” permission.

Supported:
- **Linux:** Debian and Ubuntu (verified in use); RHEL and Alpine are prepared, but not tested yet
- **Windows** and **Hyper-V** servers (Windows Update)

The page has two tabs: **Servers** (state and manual patching) and **Runs** (results of scheduled
patching).

## Server list

Columns: Server, State, Scheduled (which policy applies to the server), Last check, Last update. A
padlock marks a server where applying is approved by a superadmin.

| State | Meaning |
|---|---|
| Not checked | No check has been done yet |
| Checking… | A check is in progress |
| Updates found | There are updates that can be applied |
| Up to date | No updates available |
| Awaiting approval | An operator requested applying, waiting for a superadmin |
| Updating… | Applying is in progress |
| Updated | Applying has finished |
| Update failed / Check failed | See the diagnosis in the server details |

The **restart** label means the server needs a restart for the updates to take effect.

## Manual patching

1. Click a server → **Check for updates**. A check only reads the list of updates and installs
   nothing.
2. A list of packages (Linux: package, current and new version) or updates (Windows: name, KB, size)
   appears. All are selected; untick the ones that should not be installed if needed. Search helps
   with long lists.
3. Options:
   - **Restart automatically if needed** — if the server reports after the update that it needs a
     restart, it is restarted right away, and the application waits for it to come back
   - **Pause automatic updaters during the update** (Debian/Ubuntu) — unattended-upgrades,
     PackageKit and apt-daily are paused and are always started again afterwards
4. **Apply all** or **Apply selected**. The installation output is shown live.

Other:
- **Discard check** deletes the check result without installing anything.
- If another program was using the package manager during the check (e.g. automatic updates), the
  application shows it, and applying waits for it to finish.
- Packages that `apt` holds back by itself (“held back”) are shown, but not installed.

**The installation does not depend on the connection to the application.** It runs on the server
itself (Windows: as a task under the SYSTEM account). A lost connection or a restart of Server
Manager does not interrupt the update, and following it continues when the connection comes back.

During an update the server is “muted”: changes of its status (e.g. offline because of a restart)
are written to the logs, but do not send an email, and automation rules for that server (including
CPU, RAM and disk) are not triggered.

## Restart

When a server needs a restart after an update, the server details have a **Server restart** button.
It is also there when the check itself shows “restart needed”. After the restart the application
waits for the server to come back (through SSH) and records it.

## Superadmin approval

If “Patching: applying updates is approved by a superadmin” is on in the server form:
- an operator can start a check, but instead of “Apply” sees **Request approval**
- a superadmin sees the request (who asked, which packages, whether with an automatic restart) and
  chooses **Approve and start** or **Reject**
- the operator can withdraw the request (**Cancel request**)
- the same applies to a restart: **Approve restart**

## Automatic (scheduled) patching

Patching policies are created in **Operations → Scheduling**, category Patching (see the chapter
“Scheduling”). A policy determines when it runs, what it does (**Check only**, **Apply security** or
**Apply all**), whether the server is restarted and how many servers are done at the same time.

In the server details, the **Policy** part shows what applies to that server:
- the server follows the tenant's policies, or
- the server has its own policies (tenant policies are not applied to it), or
- automatic patching is off — the switch **No automatic patching for this server**

The **Runs** tab shows the result of every scheduled patching: per server, whether it was updated,
restarted, up to date, skipped, or whether an error occurred.

## History and logs

The server details contain the patching history (time, status, number of packages, restart). All
actions (check, request, approval, apply, restart) are written to the Logs, filter “Patching”.

## Common situations

**A check or applying failed.** The server details show a diagnosis with the most likely cause and a
suggestion what to do (e.g. the server ran out of disk space, another package manager was running,
`dpkg` was left in an interrupted state, a service failed to start after the update), together with
the command output.

**Linux needs sudo.** If the user from the server form is not root, a sudo password must be set in
the form.

**A Windows update takes long.** Cumulative updates can take tens of minutes, and so can the restart
of a Windows server after them. The status updates by itself.

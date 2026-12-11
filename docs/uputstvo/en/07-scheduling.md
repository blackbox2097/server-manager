# 7. Scheduling

The **Operations → Scheduling** page brings together all jobs that run on a schedule. Every schedule
belongs to one category:

| Category | What it does | Required permission |
|---|---|---|
| **Scripts** | Runs a script from the library on the selected servers | Managing scripts (for “Run now”: Running scripts) |
| **Patching** | Checks for or applies updates (patching policy) | Managing servers |

## List and calendar

- **List:** Name, Category, Schedule (in words), Status (Active / Paused), Next and Last run,
  actions. The status filter and search are at the top right.
- **Calendar** (switch List / Calendar), monthly or weekly view:
  - dots in the category color mark days with runs
  - when the pointer rests on a day, the runs of that day are shown
  - past runs have an outcome (successful, error, running, cancelled), future ones are “scheduled”
  - clicking a past run opens the result of that execution

Actions in the list:
- **Run now** — works even when the schedule is paused
- **Pause / Activate** — a paused schedule does not run, but stays saved
- **Edit**, **Delete**
- **Copy** — opens the form for a new schedule with all the settings of the copied one (the name
  gets “(copy)”); nothing is saved until “Save” is clicked. Useful for the same rule with another
  schedule or other servers

## New schedule

Scheduling → **New schedule**:
- **Category** and **Name** — the name must be unique in the tenant.
- **Schedule** (see below).
- The category fields (see “Scripts” and “Patching”).
- **Active** — the schedule starts running right away.
- **Email notifications** for this schedule.

### Schedule

The schedule is chosen without writing a cron expression:

| Mode | Example |
|---|---|
| **Once** | 15.12. at 22:00 — after running, the schedule pauses itself |
| **Daily** | every day, on workdays or on weekends, at 02:00 |
| **Weekly** | on Mondays and Thursdays at 23:30 |
| **Monthly** | on the 1st of the month, or e.g. “second Wednesday”, “last Saturday” (months without that day are skipped) |
| **Every…** | every 15 minutes or every 2 hours |
| **Advanced (cron)** | a standard cron expression, e.g. `0 2 * * 6` (in cron, 0 is Sunday) |

Below the choice there is a sentence describing the schedule and the next three runs, so you can
check right away whether the schedule is right.

A missed run (e.g. the application was not running at that time) is not made up for later.

## Scripts

- The **Script** from the library and the **servers** it runs on.
- The script runs the same as when started manually (see the chapter “Scripts and execution”),
  including the maximum execution time.
- Email: **Send an alert if the execution fails** and/or **Always send a report**.

## Patching (policies)

- **What it does:**
  - **Check only** — changes nothing, only records the available updates
  - **Apply security updates**
  - **Apply all updates**
- **Scope:**
  - **All servers of the tenant** — a tenant policy; it does not apply to servers that have their
    own policy
  - **Selected servers** — a server policy; it applies to the servers checked in the list and
    completely replaces all tenant policies for those servers while it is active. The same policy
    does not have to be created separately for each server. The selected servers are at the top of
    the list, numbered, and **the order is changed by dragging with the mouse**: it is the queue —
    the first N (Servers in parallel) start right away, the next one as soon as a slot frees up. For
    strictly one by one (e.g. DC1 first, and DC2 only after its restart), set Servers in parallel = 1.
- **Duration** — the longest time the policy may run (maintenance window).
- **Servers in parallel** — how many servers are updated at the same time (2 by default; with
  selected servers available when at least two are selected).
- **Restart the server if needed** — only within the duration.
- Email: **Send an alert if something fails or is skipped** and/or **Always send a report**. After
  every run one summary email goes out for all servers.

### Policy rules

- If several policies apply to a tenant, they all run, one after another, in the order they are
  scheduled. A run that has waited longer than its duration is skipped.
- When a server is deleted, it is removed from all policies; a policy for which it was the only
  server is deleted together with it.
- A paused server policy puts the server back under the tenant's policies. A server is completely
  excluded from automatic patching with the switch **No automatic patching for this server**
  (Patching → server → Policy).
- A new apply does not start if less than 30 minutes remain until the end of the duration, and no
  restart is done after the duration has expired.
- On servers where applying is approved by a superadmin, a policy that was not saved by a superadmin
  only checks for updates.
- The results are in **Patching → Runs** and in the calendar.

## Scripts take precedence

While a script runs on a server, patching of that server waits. If a script is scheduled for the
server within the next 30 minutes, applying updates and the restart wait for it to pass.

## Emails

Schedule emails go to the recipients from the **Alerts** page, each in the language chosen for that
recipient, and only if the tenant's email alerts are on (main switch).

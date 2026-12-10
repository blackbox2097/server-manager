# 8. Automation

The **Operations → Automation** page contains rules that run a script by themselves when something
happens on a server. Examples: when the disk goes over 90 %, run a cleanup; when a server recovers,
run a service check.

Creating and editing rules requires the “Managing scripts” permission.

The **Copy** button in the list opens the form for a new rule with the settings of an existing one
(the name gets “(copy)”); the rule is created only when “Save” is clicked.

## Rule

Automation → **New rule**:
- **Rule name**.
- **Event** — from the list of all events of the application, grouped by kind (servers, network
  devices, UPS, NAS).
- **Event on** — one resource of that kind or all of them in the tenant.
- **Threshold (%)** — for CPU, RAM and disk (90 by default).
- **Script** from the library.
- **Run the script on** — the server the script runs on:
  - **the server where the event happened** (default), e.g. a disk cleanup on the server whose disk
    is full
  - **a selected server**, e.g. when a server goes offline, a script on another server checks the
    network, sends a notification to another system or starts a backup service
- **Cooldown (minutes)** — the shortest time between two runs of the same rule on the same server
  (15 by default).
- **Event on: All / Selected** — with “Selected”, check the resources the rule applies to.
- **Lasts longer than (min)** — the action runs only if the state lasts that many minutes
  (0 = immediately). If the state returns before the time runs out (e.g. the server recovers, the
  power comes back, CPU drops below the threshold), the action is not run. Example: “UPS on
  battery” longer than 10 min → shut down servers. The wait survives a restart of Server Manager.
- **Only in a time window** — days of the week and time from–to (e.g. at night 22:00–06:00, past
  midnight). Outside the window the rule does not react.
- **Longest wait (min)** — while patching or another script runs on the server, the automation
  script waits (at most 30 min by default), then it is skipped.
- **Group** — rules can be grouped (button **New group**). Groups are shown as cards; **Turn group
  off** turns off all rules in it. When a group is deleted, its rules move to “No group”.

| Trigger | When it fires |
|---|---|
| Server went offline | A confirmed change of the server to offline |
| Server recovered | The server came back from warning or offline |
| CPU high / RAM high / Disk high | The measured value is at or above the threshold |
| Ad-hoc execution failed | A manually started script failed on the server |
| Scheduled execution failed | A scheduled script failed on the server |

Besides these, the list contains the events of other parts of the application: Docker container
stopped / running again, patching completed or failed, network device offline / warning /
recovered, UPS on battery / battery low / short power outage, NAS unreachable / pool problem. For
events that are not on a server, the server the script runs on is always chosen.

For the trigger **“Server went offline”**, choose another server in the field “Run the script on”:
the server that went down is usually not reachable for a script either.

When another server is chosen, the execution name in the history and logs also contains the server
where the event happened, e.g. “[Automation] Network check (event: web-01)”.

If the rule's script or the server it runs on is deleted, the rule is deleted. If a resource the
rule watches is deleted, it is removed from the rule; a rule for which it was the only resource is
deleted.

## Behaviour rules

- Rules for CPU, RAM and disk are checked at every measurement, regardless of the server status.
  While the value is above the threshold, the rule repeats at most once per cooldown.
- The cooldown is counted per server where the event happened: a rule for “All servers” can fire for
  several servers in a row, even when the script runs on the same selected server.
- An execution started by automation cannot trigger another rule (no loops).
- During patching of a server, the rules for that server are not triggered: neither “offline” and
  “recovered” (restart after the update), nor CPU, RAM and disk (higher usage during an update is
  expected).
- A rule can be temporarily **turned off** and **turned on** again without deleting it.

## History

In the rule list, the columns **Event on** and **Runs on** show which server is watched and where
the script runs.

The **Events** tab shows every event of the application (last 30 days) and the outcome per rule:
**fired**, **error**, **cooldown**, **condition not met** (e.g. the value is below the
threshold), **waits until HH:MM** (lasts longer than), **waiting (patching in progress)**,
**cancelled** (e.g. recovery), **skipped** or **outside the time window**. This shows why a rule did or did not react. CPU, RAM and disk measurements are not
recorded, unless a rule fires because of them.

The **History** tab shows executions started by rules: rule, script, time and outcome. These
executions are also shown in the Logs, with the label “[Automation]” in the script name.

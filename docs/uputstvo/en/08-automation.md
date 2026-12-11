# 8. Automation

The **Operations → Automation** page contains rules that run steps by themselves when something
happens in the application. A step is a script, a pause, a webhook or an email. Examples: when the
disk goes over 90 %, run a cleanup; when a server goes offline, post to Teams and send an email;
when the UPS is on battery for longer than 10 min, run a script on servers, wait 2 min, then run
another one.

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
- **Steps** — what the rule does, in order (see “Steps” below).
- **Cooldown (minutes)** — the shortest time between two runs of the same rule on the same server
  (15 by default).
- **Event on: All / Selected** — with “Selected”, check the resources the rule applies to.
- **Lasts longer than (min)** — the action runs only if the state lasts that many minutes
  (0 = immediately). If the state returns before the time runs out (e.g. the server recovers, the
  power comes back, CPU drops below the threshold), the action is not run. Example: “UPS on
  battery” longer than 10 min → shut down servers. The wait survives a restart of Server Manager.
- **Only in a time window** — days of the week and time from–to (e.g. at night 22:00–06:00, past
  midnight). Outside the window the rule does not react.
- **Longest wait (min)** — while patching or another script runs on the server, the rule waits
  (at most 30 min by default), then it is skipped.
- **Max per hour** — the rule runs at most this many times per hour (10 by default); above that it
  is skipped. It protects against an avalanche, e.g. when a whole tenant goes down and every server
  triggers the rule.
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

## Steps

A rule has one or more steps that run in order (**Add step**, arrows to move, bin to remove). For
each step you choose what happens **on failure**: **stop** (default — the remaining steps do not
run) or **continue with the next step**.

| Step | What it does |
|---|---|
| **Script** | A script from the library. **Run on:** the server where the event happened (default, e.g. a disk cleanup on the server whose disk is full) or **selected servers** (one or more, e.g. when a server goes offline, a script on another server checks the network or starts a backup service). The selected servers are at the top of the list, numbered, and the order is changed by dragging with the mouse. With two or more servers you choose **At the same time on all servers** or **In order, one by one** (the next server only when the script finishes on the previous one; if it fails on one, “On failure” applies — stop or continue with the next server). The next step starts only when the script finishes; the step fails if the script failed on at least one server. |
| **Wait** | A pause of 1 to 1440 min before the next step. The wait survives a Server Manager restart. It cannot be the last step. |
| **Webhook** | A call to another system (HTTP POST with a JSON body). **Format:** Generic JSON, n8n, Slack, Microsoft Teams or Telegram — the format fills in a suggested URL and body, which can be changed. An empty body = all event fields as JSON (handy for n8n). Optional headers (e.g. `Authorization: Bearer …`). The URL and header values are stored encrypted and are not shown after saving (an empty field when editing = keep the saved one). The call takes at most 10 s, with one retry if the server does not answer or returns a 5xx error. Turn off **Verify the TLS certificate** for a system with its own certificate. |
| **Email** | An email to the **tenant alert recipients** (each gets the event text in their own language) or to **custom addresses** (with a language choice). Sent immediately, outside the summary. An empty subject or text = the default (rule, event, resource, value, time). |

Webhook and email texts can use placeholders: `{{event}}` (event name), `{{resource}}` (server,
device…), `{{value}}` (e.g. 95% or the container name), `{{time}}`, `{{tenant}}`, `{{rule}}` and
`{{message}}` (all in one line, e.g. “[Company] Server went offline: web-01”).

Example — Telegram: format **Telegram**, put the bot token in the URL
(`https://api.telegram.org/bot<TOKEN>/sendMessage`) and replace `<CHAT_ID>` in the body with the
group ID. For Microsoft Teams the URL is obtained in Teams through Workflows (“Post to a channel
when a webhook request is received”).

For the trigger **“Server went offline”**, choose other servers in the script step: the server that
went down is usually not reachable for a script either.

When a script runs on selected servers, the execution name in the history and logs also contains
the server where the event happened, e.g. “[Automation] Network check (event: web-01)”.

**Test** (the button at the bottom left of the form) shows what the rule would run — in which order
and on which servers — without running or saving anything.

If the rule's script is deleted, the rule is deleted. If a server that is a step target is deleted,
it is removed from the step; a rule whose step is left without any server is deleted. If a resource
the rule watches is deleted, it is removed from the rule; a rule for which it was the only resource
is deleted.

**Server restart and shutdown** (in preparation): a rule with such a step can be saved, changed and
deleted only by a superadmin; an operator sees it with a lock and can only turn it on or off.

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

In the rule list, the column **Event on** shows what is watched and the column **Steps** what the
rule does and where.

The **Events** tab shows every event of the application (last 30 days) and the outcome per rule:
**fired**, **error**, **cooldown**, **condition not met** (e.g. the value is below the
threshold), **waits until HH:MM** (lasts longer than), **waiting (patching in progress)**,
**paused until HH:MM** (the “Wait” step), **cancelled** (e.g. recovery), **skipped** (also
**hourly limit**) or **outside the time window**. Below the outcome there is a line with the steps,
e.g. “1. Script web1, web2 ✓ · 2. Webhook hooks.slack.com ✗”; hovering shows the error. A rule that
was in the middle of its steps when Server Manager was restarted gets “error (interrupted by an
application restart)”. This shows why a rule did or did not react. CPU, RAM and disk measurements are not
recorded, unless a rule fires because of them.

The **History** tab shows executions started by rules: rule, script, time and outcome. These
executions are also shown in the Logs, with the label “[Automation]” in the script name.

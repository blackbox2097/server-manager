# 5. Scripts and execution

The **Operations** menu contains Scripts (the library of saved scripts) and Execution (running
scripts on servers).

| What | Required permission |
|---|---|
| Running scripts | Running scripts |
| Adding, editing and deleting scripts | Managing scripts |

## Script library

Scripts → **New script**:
- **Name**, **Description**.
- **OS type** — Linux (bash) or Windows (PowerShell). The filter above the list shows scripts by OS.
- **Max. execution time (min)** — empty = 15 min, at most 60. After that time the execution is
  stopped and gets the status “timed out”.
- **Script content**.

In the list: the ▶ icon opens Execution with the script loaded. Built-in scripts cannot be edited
or deleted. Search looks through the name, description, author and content.

## Execution

1. Type a script, or load one: **Load a template** (from the library) or **Quick templates** (e.g.
   disk usage, memory overview, service status, active connections).
2. Change the maximum execution time if needed.
3. **Choose servers** — filter All / Linux / Windows; “All” and “None” for quick selection.
4. **Run on N servers.**

The script runs on all selected servers at the same time. For each server you see:
- the status (running, successful, error)
- the output live, while the script runs
- the exit code and the duration

Scripts run with the privileges of the user from the server form. A Linux script can use `sudo` if a
sudo password is set in the server form. On Windows servers the script runs as PowerShell.

### Cancelling

The **Cancel** button stops all executions of that script that are still running. The process on the
server is stopped too, not just the connection to it, so the script really stops. Stopped executions
get the status “cancelled”.

### Execution statuses

| Status | Meaning |
|---|---|
| Running | The script is running |
| Successful | Finished with exit code 0 |
| Error | Finished with an exit code other than 0, or the server is not reachable |
| Timed out | The maximum execution time was exceeded |
| Cancelled | The user stopped the execution |

## Where earlier executions are shown

- **Dashboard → Recent executions**, with a button for sending the report by email.
- **Logs**, filter “Scripts”: who ran a script, when, on which servers, and with what result.

## Emails

On the **Alerts** page, in the “Script execution” part, the following is turned on per tenant:
- **Failed script execution** — an email when a script fails on some server
- **Report after every execution** — an email with the result of every run

Scheduled scripts have their own email settings (see the chapter “Scheduling”).

## Tips

- A script should run without asking anything (no interactive input). On Linux
  `DEBIAN_FRONTEND=noninteractive` is already set, so `apt` does not wait for an answer.
- Before running on many servers, try the script on one.
- For long jobs (e.g. backup), raise the maximum execution time.
- For repeating at a set time use Scheduling, and for running on an event (e.g. when a server goes
  offline) use Automation.

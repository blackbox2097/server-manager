# app/services/scheduler.py
# Izvrsilac kategorije "script" objedinjenog zakazivanja (SCHED_UNIFIED_V1, 3.12.2026).
# Registraciju, cron i "jednom" radi services/schedules.py; ovde je samo pokretanje skripte
# (isto ponasanje kao ranije "Zakazano"), upis u zajednicku istoriju (schedule_runs) i mejl
# po podesavanju rasporeda.
import logging
from datetime import datetime

import asyncpg

from app.database import fetchrow, execute
from app.services.executor import run as executor_run

logger = logging.getLogger(__name__)


async def _on_complete(exec_id: str, run_id: str, tenant_id: str, notify_on_failure: bool, notify_always: bool):
    e = await fetchrow("SELECT status FROM executions WHERE id=$1", exec_id)
    st = e["status"] if e and e["status"] in ("done", "failed", "cancelled") else "done"
    await execute("UPDATE schedule_runs SET status=$2, finished_at=NOW() WHERE id=$1", run_id, st)
    from app.services.notify import notify_scheduled_execution
    await notify_scheduled_execution(exec_id, tenant_id, notify_on_failure, notify_always)


async def fire(row: dict, occ: datetime, manual: bool, user: dict | None = None) -> dict:
    """Pokrece skriptu rasporeda. manual=True = "Pokreni odmah" (pokrece korisnik)."""
    script = await fetchrow("SELECT name, content FROM scripts WHERE id=$1", row["script_id"])
    if not script:
        raise ValueError("Skripta rasporeda vise ne postoji")
    server_ids = [str(s) for s in (row["server_ids"] or [])]
    if not server_ids:
        raise ValueError("Raspored nema nijedan server")
    tenant_id = str(row["tenant_id"])
    try:
        run = await fetchrow(
            """INSERT INTO schedule_runs (tenant_id, schedule_id, category, schedule_name, occurrence,
                                          manual, status, started_at)
               VALUES ($1, $2, 'script', $3, $4, $5, 'running', NOW()) RETURNING id""",
            row["tenant_id"], row["id"], row["name"], occ, manual)
    except asyncpg.UniqueViolationError:
        raise ValueError("Raspored je upravo pokrenut -- pokusaj ponovo za minut")
    run_id = str(run["id"])

    if manual and user:
        started_by, started_by_name = user["id"], user.get("username")
        label = f"[Rucno pokrenuto] {script['name']}"
    else:
        creator = await fetchrow("SELECT username FROM users WHERE id=$1", row["created_by"]) if row["created_by"] else None
        started_by = str(row["created_by"]) if row["created_by"] else None
        started_by_name = creator["username"] if creator else None
        label = f"[Zakazano] {script['name']}"

    async def _done(exec_id: str):
        await _on_complete(exec_id, run_id, tenant_id, row["notify_on_failure"], row["notify_always"])

    try:
        exec_id = await executor_run(
            tenant_id=tenant_id, server_ids=server_ids, content=script["content"],
            script_name=label, script_id=str(row["script_id"]),
            started_by=started_by, started_by_username=started_by_name,
            notify=False,               # zakazivanje ima sopstvenu notify logiku (_on_complete)
            on_complete=_done, trigger_source="manual" if manual else "scheduled",
        )
    except Exception as e:
        await execute("UPDATE schedule_runs SET status='failed', finished_at=NOW(), summary=$2 WHERE id=$1",
                      run_id, [{"server": "—", "result": "failed", "note": str(e)[:300]}])
        raise
    await execute("UPDATE schedule_runs SET execution_id=$2 WHERE id=$1", run_id, exec_id)
    await execute("UPDATE schedules SET last_run_at=NOW() WHERE id=$1", row["id"])
    logger.info(f"Zakazana skripta pokrenuta: {row['name']} ({row['id']}) -> execution {exec_id}")
    return {"executionId": exec_id, "runId": run_id}

# app/services/event_catalog.py -- AUTO_EVENTS_V1 (10.12.2026)
# Registracije dogadjaja, tipova resursa i akcija postojecih modula (ugovor: services/events.py).
# Nazivi dogadjaja = nazivi akcija u audit logu (audit=True) -- modul ih vec upisuje, pa nastaju sami.
# Prevodi naziva: frontend automation.ev.<izvor>.<dogadjaj>; label ovde je rezervni (srpski).
# AUTO_EVENTS_V2: cancel_by (sta ponistava "traje N min") i state (kolona/vrednosti za proveru pri isteku).
import asyncio
import logging

from app.database import fetchrow
from app.services.events import register_resource, register_event, register_action

logger = logging.getLogger(__name__)

# ── tipovi resursa ────────────────────────────────────────────────────────────
register_resource("server", "servers", "Serveri", "server.delete", where="AND active")
register_resource("network_device", "network_devices", "Mrežni uređaji", "networkdevice.delete")
register_resource("ups", "ups_devices", "UPS", "ups.delete")
register_resource("nas", "nas_devices", "NAS", "nas.delete")

PCT = {"unit": "%", "min": 1, "max": 100}

# ── serveri (monitor.py) ──────────────────────────────────────────────────────
register_event("server.status_offline", "server", "Server otišao offline", cancel_by=["server.recovery"], state=("status", ["offline"]))
register_event("server.status_warning", "server", "Server u upozorenju", cancel_by=["server.recovery"], state=("status", ["warning", "offline"]))
register_event("server.recovery", "server", "Server se oporavio")
register_event("server.conn_fallback", "server", "Prelazak na WinRM fallback", cancel_by=["server.conn_restored"], state=("conn_via", ["fallback"]))
register_event("server.conn_restored", "server", "SSH ponovo radi")
register_event("server.cpu", "server", "CPU visok", value=PCT, audit=False, persist=False)
register_event("server.ram", "server", "RAM visok", value=PCT, audit=False, persist=False)
register_event("server.disk", "server", "Disk visok", value=PCT, audit=False, persist=False)
# ── Docker kontejneri (monitor.py, resurs = Docker host) ─────────────────────
register_event("container.status_offline", "server", "Kontejner stao")
register_event("container.status_warning", "server", "Kontejner u upozorenju")
register_event("container.recovery", "server", "Kontejner ponovo radi")
# ── izvrsavanja (executor.py) ─────────────────────────────────────────────────
register_event("exec.failed", "server", "Ad-hoc izvršavanje neuspešno", audit=False)
register_event("exec.scheduled_failed", "server", "Zakazano izvršavanje neuspešno", audit=False)
# ── patching (patching.py) ────────────────────────────────────────────────────
register_event("patch.completed", "server", "Patching završen")
register_event("patch.failed", "server", "Patching neuspešan")
register_event("patch.reboot_done", "server", "Restart posle patchinga završen")
register_event("patch.reboot_failed", "server", "Restart posle patchinga neuspešan")
# ── mrezni uredjaji (snmp.py) ─────────────────────────────────────────────────
register_event("networkdevice.status_offline", "network_device", "Uređaj otišao offline", cancel_by=["networkdevice.recovery"], state=("status", ["offline"]))
register_event("networkdevice.status_warning", "network_device", "Uređaj u upozorenju", cancel_by=["networkdevice.recovery"], state=("status", ["warning", "offline"]))
register_event("networkdevice.recovery", "network_device", "Uređaj se oporavio")
# ── UPS (ups_poller.py) ───────────────────────────────────────────────────────
register_event("ups.status_on_battery", "ups", "UPS na bateriji", cancel_by=["ups.recovery"], state=("status", ["on_battery", "low_battery"]))
register_event("ups.status_low_battery", "ups", "UPS prazna baterija", cancel_by=["ups.recovery"], state=("status", ["low_battery"]))
register_event("ups.status_warning", "ups", "UPS u upozorenju", cancel_by=["ups.recovery"], state=("status", ["warning", "on_battery", "low_battery"]))
register_event("ups.status_offline", "ups", "UPS nedostupan", cancel_by=["ups.recovery"], state=("status", ["offline"]))
register_event("ups.recovery", "ups", "UPS ponovo u redu")
register_event("ups.power_blip", "ups", "Kratak prekid napajanja")
# ── NAS (nas_poller.py) ───────────────────────────────────────────────────────
register_event("nas.status_offline", "nas", "NAS nedostupan", cancel_by=["nas.recovery"], state=("status", ["offline"]))
register_event("nas.status_warning", "nas", "NAS u upozorenju", cancel_by=["nas.recovery"], state=("status", ["warning", "offline"]))
register_event("nas.recovery", "nas", "NAS ponovo u redu")
register_event("nas.pool_problem", "nas", "Problem sa pool-om/volumenom", cancel_by=["nas.pool_ok"])
register_event("nas.pool_ok", "nas", "Pool/volumen ponovo u redu")
register_event("nas.alert", "nas", "Upozorenje sa NAS-a")


# ── akcija: skripta ───────────────────────────────────────────────────────────
async def _validate_script(tid: str, action: dict, ev_def: dict):
    if not action.get("scriptId") or not await fetchrow(
            "SELECT 1 FROM scripts WHERE id=$1 AND tenant_id=$2", action["scriptId"], tid):
        raise ValueError("Skripta nije pronadjena u ovom tenantu")
    run_on = action.get("runOn") or "event"
    if run_on == "event":
        if ev_def["resource"] != "server":
            raise ValueError("Dogadjaj nije na serveru -- izaberi server na kome se skripta izvrsava")
    elif not await fetchrow("SELECT 1 FROM servers WHERE id=$1 AND tenant_id=$2 AND active", run_on, tid):
        raise ValueError("Server za izvrsavanje nije pronadjen u ovom tenantu")
    action["runOn"] = run_on


async def _run_script(rule: dict, action: dict, ev: dict) -> dict:
    """Isti executor.run() kao rucno/zakazano izvrsavanje (SSH/WinRM fallback)."""
    from app.services.executor import run as executor_run
    script = await fetchrow("SELECT name, content FROM scripts WHERE id=$1", action.get("scriptId"))
    if not script:
        return {"ok": False, "error": "Skripta ne postoji"}
    run_on = action.get("runOn") or "event"
    if run_on == "event":
        if ev["resource_type"] != "server" or not ev["resource_id"]:
            return {"ok": False, "error": "Dogadjaj nije na serveru"}
        run_on = ev["resource_id"]
    srv = await fetchrow("SELECT id, name FROM servers WHERE id=$1 AND tenant_id=$2 AND active",
                         run_on, ev["tenant_id"])
    if not srv:
        return {"ok": False, "error": "Server za izvrsavanje ne postoji"}
    name = f"[Automatizacija] {script['name']}"
    if str(srv["id"]) != ev["resource_id"]:
        name += f" (događaj: {ev.get('resource_name') or ev['resource_id'] or ev['type']})"
    fut = asyncio.get_running_loop().create_future()

    async def _done(eid):
        if not fut.done():
            fut.set_result(eid)
    await executor_run(
        tenant_id=ev["tenant_id"], server_ids=[str(srv["id"])], content=script["content"],
        script_name=name, script_id=str(action["scriptId"]), started_by=str(rule["operator_id"]),
        started_by_username=f"automatizacija: {rule['name']}", notify=False,
        rule_id=str(rule["id"]), trigger_source="automation", on_complete=_done)
    try:
        eid = await asyncio.wait_for(fut, 10)
    except asyncio.TimeoutError:
        return {"ok": True, "server": srv["name"]}
    st = await fetchrow("SELECT status FROM executions WHERE id=$1", eid)
    status = st["status"] if st else None
    return {"ok": status == "done", "executionId": eid, "execStatus": status, "server": srv["name"]}


async def _script_busy(tid: str, action: dict, ev: dict) -> str | None:
    """AUTO_EVENTS_V2: jedan posao po serveru -- skripta automatizacije ceka patching (provera,
    primena, restart) i drugu skriptu na serveru izvrsavanja. Obrnuto: patching vec ceka
    skripte (patch_schedule._script_running vidi i skripte automatizacije)."""
    run_on = action.get("runOn") or "event"
    sid = ev["resource_id"] if run_on == "event" else run_on
    if not sid or (run_on == "event" and ev["resource_type"] != "server"):
        return None
    if await fetchrow(
            """SELECT 1 FROM servers s WHERE s.id=$1 AND (s.patch_mute_until > NOW() OR EXISTS (
                 SELECT 1 FROM patch_runs r WHERE r.server_id = s.id
                    AND (r.status IN ('checking', 'running') OR r.reboot_status = 'rebooting')))""", sid):
        return "patching"
    r = await fetchrow(
        """SELECT e.script_name FROM execution_results er JOIN executions e ON e.id = er.execution_id
            WHERE er.server_id=$1 AND er.status IN ('pending', 'running') AND e.status='running'
            LIMIT 1""", sid)
    return f"script: {r['script_name']}" if r else None


register_action("script", "Pokreni skriptu", _run_script, _validate_script,
                refs={"script.delete": "scriptId", "server.delete": "runOn"}, busy=_script_busy)

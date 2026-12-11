# app/services/event_catalog.py -- AUTO_EVENTS_V1 (10.12.2026)
# Registracije dogadjaja, tipova resursa i akcija postojecih modula (ugovor: services/events.py).
# Nazivi dogadjaja = nazivi akcija u audit logu (audit=True) -- modul ih vec upisuje, pa nastaju sami.
# Prevodi naziva: frontend automation.ev.<izvor>.<dogadjaj>; label ovde je rezervni (srpski).
# AUTO_EVENTS_V2: cancel_by (sta ponistava "traje N min") i state (kolona/vrednosti za proveru pri isteku).
# AUTO_STEPS_V1: akcija skripta ima listu ciljeva (targets) i ceka kraj izvrsavanja (sledeci korak
# krece tek posle nje); LABEL_EN -- engleski naziv dogadjaja za mejl/webhook (jezik primaoca).
import asyncio
import logging

from app.database import fetch, fetchrow
from app.services.events import register_resource, register_event, register_action, step_targets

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

# engleski nazivi (isti kao frontend automation.ev.*) -- za tekst mejla/webhook-a; nov dogadjaj bez
# engleskog naziva koristi srpski label
LABEL_EN = {
    "server.status_offline": "Server went offline",
    "server.status_warning": "Server in warning",
    "server.recovery": "Server recovered",
    "server.conn_fallback": "Switched to WinRM fallback",
    "server.conn_restored": "SSH works again",
    "server.cpu": "CPU high",
    "server.ram": "RAM high",
    "server.disk": "Disk high",
    "container.status_offline": "Container stopped",
    "container.status_warning": "Container in warning",
    "container.recovery": "Container running again",
    "exec.failed": "Ad-hoc execution failed",
    "exec.scheduled_failed": "Scheduled execution failed",
    "patch.completed": "Patching completed",
    "patch.failed": "Patching failed",
    "patch.reboot_done": "Restart after patching done",
    "patch.reboot_failed": "Restart after patching failed",
    "networkdevice.status_offline": "Device went offline",
    "networkdevice.status_warning": "Device in warning",
    "networkdevice.recovery": "Device recovered",
    "ups.status_on_battery": "UPS on battery",
    "ups.status_low_battery": "UPS battery low",
    "ups.status_warning": "UPS in warning",
    "ups.status_offline": "UPS unreachable",
    "ups.recovery": "UPS OK again",
    "ups.power_blip": "Short power outage",
    "nas.status_offline": "NAS unreachable",
    "nas.status_warning": "NAS in warning",
    "nas.recovery": "NAS OK again",
    "nas.pool_problem": "Pool/volume problem",
    "nas.pool_ok": "Pool/volume OK again",
    "nas.alert": "Alert from NAS",
}


# ── akcija: skripta ───────────────────────────────────────────────────────────
SCRIPT_WAIT_SEC = 65 * 60      # najduzi timeout skripte je 60 min (scripts.timeout_sec)


async def _validate_script(tid: str, action: dict, ev_def: dict):
    if not action.get("scriptId") or not await fetchrow(
            "SELECT 1 FROM scripts WHERE id=$1 AND tenant_id=$2", action["scriptId"], tid):
        raise ValueError("Skripta nije pronadjena u ovom tenantu")
    # ORDER_PICK_V1: "redom" ima smisla samo za listu od 2+ servera
    t = action.get("targets")
    if action.get("sequential") and isinstance(t, list) and len(t) > 1:
        action["sequential"] = True
    else:
        action.pop("sequential", None)


async def _describe_script(tid: str, action: dict) -> dict:
    r = await fetchrow("SELECT name FROM scripts WHERE id=$1", action.get("scriptId"))
    return {"detail": r["name"] if r else "?", **({"sequential": True} if action.get("sequential") else {})}


async def _run_script(rule: dict, action: dict, ev: dict) -> dict:
    """Isti executor.run() kao rucno/zakazano izvrsavanje (SSH/WinRM fallback). Ceka kraj
    izvrsavanja, da sledeci korak krene tek posle skripte. ORDER_PICK_V1: serveri idu redosledom
    iz koraka; sequential = jedan po jedan (sledeci tek posle prethodnog; pri neuspehu vazi onError)."""
    script = await fetchrow("SELECT name, content FROM scripts WHERE id=$1", action.get("scriptId"))
    if not script:
        return {"ok": False, "error": "Skripta ne postoji"}
    sids = step_targets(action, ev)
    if not sids:
        return {"ok": False, "error": "Dogadjaj nije na serveru"}
    rows = await fetch("SELECT id, name FROM servers WHERE id = ANY($1::uuid[]) AND tenant_id=$2 AND active",
                       sids, ev["tenant_id"])
    pos = {s: i for i, s in enumerate(sids)}
    srvs = sorted(rows, key=lambda x: pos.get(str(x["id"]), 0))
    if not srvs:
        return {"ok": False, "error": "Server za izvrsavanje ne postoji"}
    name = f"[Automatizacija] {script['name']}"
    if [str(x["id"]) for x in srvs] != [ev["resource_id"]]:
        name += f" (događaj: {ev.get('resource_name') or ev['resource_id'] or ev['type']})"
    names = [x["name"] for x in srvs]
    if not action.get("sequential") or len(srvs) < 2:
        res = await _exec_once(rule, action, ev, script, name, srvs)
        return {**res, "targets": names}
    failed, skipped, eids = [], [], []
    for i, srv in enumerate(srvs):
        res = await _exec_once(rule, action, ev, script, name, [srv])
        if res.get("executionId"):
            eids.append(res["executionId"])
        if not res["ok"]:
            failed.append(srv["name"])
            if action.get("onError") != "continue":
                skipped = names[i + 1:]
                break
    out = {"ok": not failed, "targets": names, "failed": failed, "sequential": True, "executionIds": eids}
    if skipped:
        out["skipped"] = skipped
    return out


async def _exec_once(rule: dict, action: dict, ev: dict, script, name: str, srvs: list) -> dict:
    from app.services.executor import run as executor_run
    fut = asyncio.get_running_loop().create_future()

    async def _done(eid):
        if not fut.done():
            fut.set_result(eid)
    eid = await executor_run(
        tenant_id=ev["tenant_id"], server_ids=[str(x["id"]) for x in srvs], content=script["content"],
        script_name=name, script_id=str(action["scriptId"]), started_by=str(rule["operator_id"]),
        started_by_username=f"automatizacija: {rule['name']}", notify=False,
        rule_id=str(rule["id"]), trigger_source="automation", on_complete=_done)
    try:
        await asyncio.wait_for(fut, SCRIPT_WAIT_SEC)
    except asyncio.TimeoutError:
        return {"ok": False, "executionId": eid, "failed": [x["name"] for x in srvs],
                "error": "Skripta nije zavrsena na vreme"}
    st = await fetchrow("SELECT status, error_count FROM executions WHERE id=$1", eid)
    failed = [r["server_name"] for r in await fetch(
        "SELECT server_name FROM execution_results WHERE execution_id=$1 AND status <> 'success' ORDER BY server_name", eid)]
    ok = bool(st) and st["status"] == "done" and not st["error_count"]
    return {"ok": ok, "executionId": eid, "execStatus": st["status"] if st else None, "failed": failed}


async def _script_busy(tid: str, action: dict, ev: dict) -> str | None:
    """AUTO_EVENTS_V2: jedan posao po serveru -- skripta automatizacije ceka patching (provera,
    primena, restart) i drugu skriptu na serverima izvrsavanja. Obrnuto: patching vec ceka
    skripte (patch_schedule._script_running vidi i skripte automatizacije)."""
    for sid in step_targets(action, ev):
        why = await server_busy(sid)
        if why:
            return why
    return None


async def server_busy(sid: str) -> str | None:
    """Patching ili skripta u toku na serveru (zajednicko za akcije nad serverom)."""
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
                refs={"script.delete": "scriptId"}, busy=_script_busy, targets="server",
                describe=_describe_script)

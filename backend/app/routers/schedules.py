# app/routers/schedules.py
# SCHED_UNIFIED_V1 (3.12.2026): objedinjeno zakazivanje -- jedan API za sve kategorije
# (script | patch). Zamenjuje stari /schedules (samo skripte) i /patching/schedules.
# Pregled je dozvoljen svakom ko vidi tenant; izmena trazi dozvolu kategorije.
import json
from datetime import datetime

import asyncpg
from fastapi import APIRouter, HTTPException, Depends, Request
from app.services.i18n import translate as _tr, lang_of   # I18N_V1
from pydantic import BaseModel

from app.database import fetch, fetchrow, execute
from app.services.auth import get_current_user, check_tenant_perm
from app.services.audit import log_event
from app.services import schedules as core

router = APIRouter(prefix="/api/tenants", tags=["schedules"])

MANAGE_PERM = {"script": "perm_scripts_manage", "patch": "perm_servers_manage"}
RUN_PERM = {"script": "perm_scripts_run", "patch": "perm_servers_manage"}
CATEGORY_LABEL = {"script": "Skripte", "patch": "Patching"}


def _ip(req: Request) -> str | None:
    return req.client.host if req.client else None


class ScheduleIn(BaseModel):
    category: str
    name: str
    cronExpression: str | None = None
    runOnceAt: datetime | None = None
    active: bool = True
    notifyOnFailure: bool = True
    notifyAlways: bool = False
    # skripte
    scriptId: str | None = None
    serverIds: list[str] = []            # PATCH_MULTI_V1: i patching -- prazno = svi serveri tenanta
    # patching
    action: str = "check_only"
    durationMin: int = 180
    autoReboot: bool = False
    pauseUpdaters: bool = False
    maxParallel: int = 2


class PreviewIn(BaseModel):
    cronExpression: str | None = None
    runOnceAt: datetime | None = None


def _when(body) -> tuple[str | None, datetime | None]:
    cron = core.normalize_cron(body.cronExpression) if body.cronExpression else None
    once = body.runOnceAt
    if bool(cron) == bool(once):
        raise HTTPException(400, "Izaberi raspored: ponavljanje (cron) ili jednokratno vreme")
    if once and once.tzinfo is None:
        once = once.replace(tzinfo=core.tz())
    if cron:
        try:
            core.make_trigger(cron)
        except ValueError as e:
            raise HTTPException(400, str(e))
    return cron, once


async def _validate(tid: str, body: ScheduleIn) -> tuple[str | None, datetime | None, dict]:
    if body.category not in core.CATEGORIES:
        raise HTTPException(400, "Nepoznata kategorija")
    body.name = (body.name or "").strip()[:100]
    if not body.name:
        raise HTTPException(400, "Naziv je obavezan")
    cron, once = _when(body)
    if once and body.active and once <= core.now_local():
        raise HTTPException(400, "Vreme jednokratnog pokretanja je već prošlo")
    params: dict = {}
    if body.category == "script":
        if not body.scriptId or not await fetchrow(
                "SELECT 1 FROM scripts WHERE id=$1 AND tenant_id=$2", body.scriptId, tid):
            raise HTTPException(400, "Odaberi skriptu iz ovog tenanta")
        if not body.serverIds:
            raise HTTPException(400, "Odaberi bar jedan server")
        n = await fetch("SELECT id FROM servers WHERE tenant_id=$1 AND id = ANY($2::uuid[]) AND active",
                        tid, body.serverIds)
        if len(n) != len(set(body.serverIds)):
            raise HTTPException(400, "Jedan ili vise odabranih servera ne postoji u ovom tenantu")
    else:
        from app.services import patch_schedule as ps, patching as psvc
        if body.action not in ps.ACTIONS:
            raise HTTPException(400, "Nepoznata akcija")
        if not (15 <= body.durationMin <= 1440):
            raise HTTPException(400, "Trajanje mora biti 15 min do 24 h")
        if not (1 <= body.maxParallel <= 20):
            raise HTTPException(400, "Paralelno: 1 do 20 servera")
        if body.serverIds:
            n = await fetch(
                """SELECT id FROM servers WHERE tenant_id=$1 AND id = ANY($2::uuid[]) AND active
                     AND os_type = ANY($3::text[])""", tid, body.serverIds, list(psvc.PATCHABLE_OS))
            if len(n) != len(set(body.serverIds)):
                raise HTTPException(400, "Jedan ili vise odabranih servera ne pripada ovom tenantu ili ne podrzava patching")
        applies = body.action != "check_only"
        params = {"action": body.action, "duration_min": body.durationMin,
                  "auto_reboot": body.autoReboot and applies, "pause_updaters": body.pauseUpdaters and applies,
                  "max_parallel": body.maxParallel}
    return cron, once, params


def _status_of(run) -> str | None:
    if not run:
        return None
    st = run["status"]
    if st in ("queued", "running"):
        return "running"
    if run["category"] == "patch":
        res = run["summary"] or []
        if isinstance(res, str):
            res = json.loads(res)
        bad = st in ("interrupted", "skipped", "failed") or any(r.get("result") in ("failed", "skipped") for r in res)
        return "failed" if bad else "done"
    return {"done": "done", "cancelled": "cancelled"}.get(st, "failed")


def _out(r, last=None, names: dict | None = None) -> dict:
    d = {}
    for k, v in dict(r).items():
        if isinstance(v, datetime):
            d[k] = v.isoformat()
        elif isinstance(v, list):
            d[k] = [str(x) for x in v]
        elif k in ("id", "tenant_id", "script_id", "server_id", "created_by") and v is not None:
            d[k] = str(v)
        else:
            d[k] = v
    p = d.get("params") or {}
    if isinstance(p, str):
        p = json.loads(p)
    d["params"] = p
    if r["category"] == "patch":
        from app.services.patch_schedule import PARAM_DEFAULTS
        for k, v in PARAM_DEFAULTS.items():
            d[k] = p.get(k, v)
    names = names or {}
    d["server_names"] = [names.get(str(x), "?") for x in (r["server_ids"] or [])]
    nr = core.get_next(str(r["id"])) if r["active"] else None
    d["next_run_at"] = nr.isoformat() if nr else None
    d["last_status"] = _status_of(last)
    d["last_execution_id"] = str(last["execution_id"]) if last and last["execution_id"] else None
    return d


async def _load(tid: str, sid: str | None = None, category: str | None = None) -> list[dict]:
    rows = await fetch(
        """SELECT sc.*, s.name AS script_name, sv.name AS server_name, u.username AS created_by_name
             FROM schedules sc
             LEFT JOIN scripts s ON s.id = sc.script_id
             LEFT JOIN servers sv ON sv.id = sc.server_id
             LEFT JOIN users u ON u.id = sc.created_by
            WHERE sc.tenant_id=$1 AND ($2::uuid IS NULL OR sc.id=$2) AND ($3::text IS NULL OR sc.category=$3)
            ORDER BY sc.name""", tid, sid, category)
    last = {str(x["schedule_id"]): x for x in await fetch(
        """SELECT DISTINCT ON (schedule_id) schedule_id, category, status, summary, execution_id, occurrence
             FROM schedule_runs WHERE tenant_id=$1 AND schedule_id IS NOT NULL
            ORDER BY schedule_id, occurrence DESC, created_at DESC""", tid)}
    names = {str(x["id"]): x["name"] for x in await fetch("SELECT id, name FROM servers WHERE tenant_id=$1", tid)}
    return [_out(r, last.get(str(r["id"])), names) for r in rows]


async def _get(tid: str, sid: str):
    row = await fetchrow("SELECT * FROM schedules WHERE id=$1 AND tenant_id=$2", sid, tid)
    if not row:
        raise HTTPException(404, "Raspored nije pronadjen")
    return row


@router.get("/{tid}/schedules")
async def list_schedules(tid: str, category: str | None = None, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    return await _load(tid, category=category if category in core.CATEGORIES else None)


@router.post("/{tid}/schedules/preview")
async def preview(tid: str, body: PreviewIn, request: Request, user=Depends(get_current_user)):
    """Sledeca pokretanja za formu -- isti parser i vremenska zona kao pravo zakazivanje."""
    await check_tenant_perm(tid, user)
    try:
        cron, once = _when(body)
        return {"next": [d.isoformat() for d in core.next_runs(cron, once, 3)], "error": None}
    except HTTPException as e:
        return {"next": [], "error": _tr(e.detail, lang_of(request))}   # I18N_V1


async def _save(tid: str, sid: str | None, body: ScheduleIn, user: dict, req: Request):
    await check_tenant_perm(tid, user, MANAGE_PERM.get(body.category, "perm_scripts_manage"))
    if sid:
        cur = await _get(tid, sid)
        if cur["category"] != body.category:
            raise HTTPException(400, "Kategorija rasporeda ne moze da se menja")
    cron, once, params = await _validate(tid, body)
    is_patch = body.category == "patch"
    vals = (body.name, cron, once, body.active, body.notifyOnFailure, body.notifyAlways,
            body.scriptId if not is_patch else None,
            list(dict.fromkeys(body.serverIds)),
            None,                                    # server_id se vise ne koristi
            params, is_patch and user["role"] == "superadmin", user.get("username"))  # jsonb kodek radi json.dumps
    try:
        if sid:
            row = await fetchrow(
                """UPDATE schedules SET name=$3, cron_expression=$4, run_once_at=$5, active=$6,
                          notify_on_failure=$7, notify_always=$8, script_id=$9, server_ids=$10::uuid[],
                          server_id=$11, params=$12::jsonb, set_by_superadmin=$13, updated_by_name=$14
                    WHERE id=$1 AND tenant_id=$2 RETURNING *""", sid, tid, *vals)
        else:
            row = await fetchrow(
                """INSERT INTO schedules (tenant_id, category, name, cron_expression, run_once_at, active,
                          notify_on_failure, notify_always, script_id, server_ids, server_id, params,
                          set_by_superadmin, updated_by_name, created_by)
                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::uuid[],$11,$12::jsonb,$13,$14,$15) RETURNING *""",
                tid, body.category, *vals, user["id"])
    except asyncpg.UniqueViolationError:
        raise HTTPException(409, "Raspored sa tim nazivom već postoji u ovom tenantu")
    try:
        core.register(dict(row))
    except ValueError as e:
        raise HTTPException(400, str(e))
    await log_event("schedule.update" if sid else "schedule.create", user_id=user["id"],
                    username=user.get("username"), tenant_id=tid, ip_address=_ip(req),
                    resource_type="schedule", resource_id=str(row["id"]),
                    details={"name": row["name"], "category": CATEGORY_LABEL[row["category"]],
                             "cron": row["cron_expression"],
                             "once": row["run_once_at"].isoformat() if row["run_once_at"] else None})
    return (await _load(tid, str(row["id"])))[0]


@router.post("/{tid}/schedules", status_code=201)
async def create_schedule(tid: str, body: ScheduleIn, req: Request, user=Depends(get_current_user)):
    return await _save(tid, None, body, user, req)


@router.put("/{tid}/schedules/{sid}")
async def update_schedule(tid: str, sid: str, body: ScheduleIn, req: Request, user=Depends(get_current_user)):
    return await _save(tid, sid, body, user, req)


@router.post("/{tid}/schedules/{sid}/toggle")
async def toggle_schedule(tid: str, sid: str, req: Request, user=Depends(get_current_user)):
    cur = await _get(tid, sid)
    await check_tenant_perm(tid, user, MANAGE_PERM[cur["category"]])
    if not cur["active"] and cur["run_once_at"] and cur["run_once_at"] <= core.now_local():
        raise HTTPException(400, "Vreme jednokratnog pokretanja je prošlo -- izmeni raspored")
    row = await fetchrow("UPDATE schedules SET active = NOT active WHERE id=$1 RETURNING *", sid)
    try:
        core.register(dict(row))
    except ValueError as e:
        raise HTTPException(400, str(e))
    await log_event("schedule.toggle", user_id=user["id"], username=user.get("username"), tenant_id=tid,
                    ip_address=_ip(req), resource_type="schedule", resource_id=sid,
                    details={"name": row["name"], "category": CATEGORY_LABEL[row["category"]], "active": row["active"]})
    return (await _load(tid, sid))[0]


@router.post("/{tid}/schedules/{sid}/run-now")
async def run_now(tid: str, sid: str, req: Request, user=Depends(get_current_user)):
    cur = await _get(tid, sid)
    await check_tenant_perm(tid, user, RUN_PERM[cur["category"]])
    try:
        res = await core.run_now(dict(cur), user)
    except ValueError as e:
        raise HTTPException(409, str(e))
    await log_event("schedule.run_now", user_id=user["id"], username=user.get("username"), tenant_id=tid,
                    ip_address=_ip(req), resource_type="schedule", resource_id=sid,
                    details={"name": cur["name"], "category": CATEGORY_LABEL[cur["category"]]})
    return res


@router.delete("/{tid}/schedules/{sid}")
async def delete_schedule(tid: str, sid: str, req: Request, user=Depends(get_current_user)):
    cur = await _get(tid, sid)
    await check_tenant_perm(tid, user, MANAGE_PERM[cur["category"]])
    await execute("DELETE FROM schedules WHERE id=$1", sid)
    core.unregister(sid)
    await log_event("schedule.delete", user_id=user["id"], username=user.get("username"), tenant_id=tid,
                    ip_address=_ip(req), resource_type="schedule", resource_id=sid,
                    details={"name": cur["name"], "category": CATEGORY_LABEL[cur["category"]]})
    return {"ok": True}


# ── SCHED_CAL_V1: termini za kalendar (buduci iz crona + prosli iz istorije) ──
@router.get("/{tid}/schedules/occurrences")
async def occurrences(tid: str, start: datetime, end: datetime, category: str | None = None,
                      user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    if start.tzinfo is None:
        start = start.replace(tzinfo=core.tz())
    if end.tzinfo is None:
        end = end.replace(tzinfo=core.tz())
    if end <= start or (end - start).days > 62:
        raise HTTPException(400, "Opseg mora biti izmedju 1 dana i 62 dana")
    cat = category if category in core.CATEGORIES else None
    from datetime import timedelta
    from app.services import patch_schedule as ps
    now = core.now_local()
    rows = await fetch(
        """SELECT sc.*, s.name AS script_name, sv.name AS server_name FROM schedules sc
             LEFT JOIN scripts s ON s.id = sc.script_id LEFT JOIN servers sv ON sv.id = sc.server_id
            WHERE sc.tenant_id=$1 AND ($2::text IS NULL OR sc.category=$2)""", tid, cat)
    names = {str(x["id"]): x["name"] for x in await fetch("SELECT id, name FROM servers WHERE tenant_id=$1", tid)}
    by_id, items = {}, []
    for r in rows:
        d = _out(r, None, names)
        if r["category"] == "patch":
            srv = await ps.servers_for(ps.flat(r))
            d["target_ids"] = [str(x["id"]) for x in srv]
            nm = d["server_names"]
            d["target"] = ((", ".join(nm) if len(nm) <= 3 else f"{len(nm)} servera") if r["server_ids"]
                           else f"svi serveri tenanta ({len(srv)})")
        else:
            d["target_ids"] = d["server_ids"]
            d["target"] = ", ".join(d["server_names"]) if len(d["server_names"]) <= 3 else f"{len(d['server_names'])} servera"
        by_id[str(r["id"])] = d
        if not r["active"]:
            continue
        try:
            occ = core.occurrences(r["cron_expression"], r["run_once_at"], max(start, now), end, limit=500)
        except ValueError:
            continue
        for t in occ:
            items.append({"scheduleId": str(r["id"]), "at": t.isoformat(),
                          "endsAt": (t + timedelta(minutes=int(d.get("duration_min") or 180))).isoformat()
                                    if r["category"] == "patch" else None,
                          "state": "planned"})
    runs = await fetch(
        """SELECT * FROM schedule_runs WHERE tenant_id=$1 AND occurrence >= $2 AND occurrence < $3
              AND ($4::text IS NULL OR category=$4) ORDER BY occurrence""", tid, start, end, cat)
    for x in runs:
        summary = x["summary"]
        if isinstance(summary, str):
            summary = json.loads(summary)
        items.append({"scheduleId": str(x["schedule_id"]) if x["schedule_id"] else None,
                      "runId": str(x["id"]), "at": x["occurrence"].isoformat(),
                      # prosli termin: stvarni kraj (finished_at); dok traje: planirani kraj trajanja
                      "endsAt": (x["finished_at"] or x["ends_at"]).isoformat() if (x["finished_at"] or x["ends_at"]) else None,
                      "state": _status_of(x), "manual": x["manual"], "category": x["category"],
                      "name": x["schedule_name"], "serverName": x["server_name"],
                      "executionId": str(x["execution_id"]) if x["execution_id"] else None,
                      "summary": summary})
    return {"schedules": by_id, "items": items, "now": now.isoformat()}


@router.get("/{tid}/schedule-runs")
async def list_runs(tid: str, category: str | None = None, scheduleId: str | None = None,
                    limit: int = 50, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    rows = await fetch(
        """SELECT * FROM schedule_runs WHERE tenant_id=$1
              AND ($2::text IS NULL OR category=$2) AND ($3::uuid IS NULL OR schedule_id=$3)
            ORDER BY occurrence DESC, created_at DESC LIMIT $4""",
        tid, category if category in core.CATEGORIES else None, scheduleId, min(max(limit, 1), 200))
    out = []
    for r in rows:
        d = {k: (v.isoformat() if isinstance(v, datetime) else (str(v) if k.endswith("id") and v is not None else v))
             for k, v in dict(r).items()}
        if isinstance(d.get("summary"), str):
            d["summary"] = json.loads(d["summary"])
        out.append(d)
    return out

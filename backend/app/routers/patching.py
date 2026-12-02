# app/routers/patching.py
# PATCHING_V1 (2.12.2026): rucni patching -- provera, izbor, primena, odobrenje superadmina.
import asyncpg
from fastapi import APIRouter, HTTPException, Depends, Request
from pydantic import BaseModel

from app.database import fetch, fetchrow, execute
from app.services.auth import get_current_user, check_tenant_perm
from app.services.audit import log_event
from app.services.bgtasks import create_bg_task
from app.services import patching as svc

router = APIRouter(prefix="/api/tenants", tags=["patching"])

PERM = "perm_servers_manage"


def _ip(req: Request) -> str | None:
    return req.headers.get("x-real-ip") or (req.client.host if req.client else None)


@router.get("/{tid}/patching/servers")
async def list_patch_servers(tid: str, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    rows = await fetch(
        """SELECT s.id, s.name, host(s.ip_address) AS ip_address, s.os_type, s.os_name, s.status,
                  s.patch_require_approval,
                  r.id AS run_id, r.status AS run_status, r.os_family,
                  jsonb_array_length(COALESCE(r.packages, '[]'::jsonb)) AS update_count,
                  (SELECT count(*) FROM jsonb_array_elements(COALESCE(r.packages, '[]'::jsonb)) e
                    WHERE (e->>'security')::boolean) AS security_count,
                  r.reboot_required, r.error, r.check_done_at, r.completed_at, r.created_at AS run_created_at,
                  r.requested_by_name, r.reboot_status, r.auto_reboot,
                  (SELECT max(completed_at) FROM patch_runs x
                    WHERE x.server_id = s.id AND x.status = 'completed') AS last_patched_at
           FROM servers s
           LEFT JOIN LATERAL (
               SELECT * FROM patch_runs WHERE server_id = s.id ORDER BY created_at DESC LIMIT 1
           ) r ON true
           WHERE s.tenant_id=$1 AND s.active=true AND s.os_type = ANY($2::text[])
           ORDER BY s.name""", tid, list(svc.PATCHABLE_OS))
    out = []
    for r in rows:
        d = svc._jsonable(r)
        d["id"] = str(r["id"])
        d["run_id"] = str(r["run_id"]) if r["run_id"] else None
        out.append(d)
    return out


async def _start_check(tid: str, sid: str, user: dict) -> str:
    s = await fetchrow(
        "SELECT id, name, os_type FROM servers WHERE id=$1 AND tenant_id=$2 AND active=true", sid, tid)
    if not s:
        raise HTTPException(404, "Server nije pronadjen")
    if s["os_type"] not in svc.PATCHABLE_OS:
        raise HTTPException(400, "Patching nije podrzan za ovaj tip servera")
    if await fetchrow("SELECT 1 FROM patch_runs WHERE server_id=$1 AND reboot_status='rebooting'", sid):
        raise HTTPException(409, f"{s['name']}: server se upravo restartuje")
    try:
        row = await fetchrow(
            """INSERT INTO patch_runs (tenant_id, server_id, status, checked_by, checked_by_name)
               VALUES ($1, $2, 'checking', $3, $4) RETURNING id""",
            tid, sid, user["id"], user.get("username"))
    except asyncpg.UniqueViolationError:
        raise HTTPException(409, f"{s['name']}: provera ili azuriranje vec traje")
    # starije nepokrenute provere istog servera vise ne vaze
    await execute("""UPDATE patch_runs SET status='cancelled', completed_at=NOW()
                     WHERE server_id=$1 AND id<>$2 AND status IN ('available','pending_approval')""",
                  sid, row["id"])
    rid = str(row["id"])
    await svc._update(rid)
    create_bg_task(svc.run_check(rid))
    return rid


@router.post("/{tid}/patching/servers/{sid}/check")
async def check_server(tid: str, sid: str, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, PERM)
    return {"runId": await _start_check(tid, sid, user)}


class CheckAll(BaseModel):
    serverIds: list[str] | None = None


@router.post("/{tid}/patching/check-all")
async def check_all(tid: str, body: CheckAll, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, PERM)
    rows = await fetch(
        """SELECT s.id FROM servers s WHERE s.tenant_id=$1 AND s.active=true AND s.os_type = ANY($2::text[])
             AND NOT EXISTS (SELECT 1 FROM patch_runs r WHERE r.server_id=s.id AND r.status IN ('checking','running'))""",
        tid, list(svc.PATCHABLE_OS))
    ids = [str(r["id"]) for r in rows if not body.serverIds or str(r["id"]) in body.serverIds]
    started = []
    for sid in ids:
        try:
            started.append(await _start_check(tid, sid, user))
        except HTTPException:
            pass
    return {"started": len(started)}


@router.get("/{tid}/patching/runs")
async def list_runs(tid: str, serverId: str | None = None, limit: int = 50, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    rows = await fetch(
        f"""SELECT {svc.summary_cols('r')}, s.name AS server_name
            FROM patch_runs r JOIN servers s ON s.id = r.server_id
            WHERE r.tenant_id=$1 AND ($2::uuid IS NULL OR r.server_id=$2::uuid)
            ORDER BY r.created_at DESC LIMIT $3""", tid, serverId, min(max(limit, 1), 200))
    return [svc._jsonable(r) for r in rows]


@router.get("/{tid}/patching/runs/{rid}")
async def get_run(tid: str, rid: str, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    r = await fetchrow(
        """SELECT r.*, s.name AS server_name, s.patch_require_approval
           FROM patch_runs r JOIN servers s ON s.id = r.server_id
           WHERE r.id=$1 AND r.tenant_id=$2""", rid, tid)
    if not r:
        raise HTTPException(404, "Pokretanje nije pronadjeno")
    d = svc._jsonable(r)
    d.pop("remote", None)
    return d


class ApplyIn(BaseModel):
    packages: list[str] | None = None   # None = sve; Linux: imena paketa, Windows: UpdateID
    pauseUpdaters: bool = False
    autoReboot: bool = False            # PATCHING_REBOOT_V1: restart posle primene ako je potreban


async def _begin_apply(rid: str, from_status: str):
    try:
        row = await fetchrow(
            """UPDATE patch_runs SET status='running', started_at=NOW()
               WHERE id=$1 AND status=$2 RETURNING id""", rid, from_status)
    except asyncpg.UniqueViolationError:
        raise HTTPException(409, "Za ovaj server vec traje provera ili azuriranje")
    if not row:
        raise HTTPException(409, "Stanje se u medjuvremenu promenilo -- osvezi")
    await svc._update(rid)
    create_bg_task(svc.run_apply(rid))


@router.post("/{tid}/patching/runs/{rid}/apply")
async def apply_run(tid: str, rid: str, body: ApplyIn, req: Request, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, PERM)
    r = await fetchrow(
        """SELECT r.id, r.status, r.os_family, r.packages, r.server_id, r.tenant_id,
                  s.name, s.patch_require_approval
           FROM patch_runs r JOIN servers s ON s.id = r.server_id
           WHERE r.id=$1 AND r.tenant_id=$2""", rid, tid)
    if not r:
        raise HTTPException(404, "Pokretanje nije pronadjeno")
    if r["status"] != "available":
        raise HTTPException(409, "Azuriranje moze da se primeni samo posle provere koja je nasla azuriranja")
    if await fetchrow("SELECT 1 FROM patch_runs WHERE server_id=$1 AND reboot_status IN ('rebooting','pending_approval')",
                      r["server_id"]):
        raise HTTPException(409, "Za server je u toku restart ili zahtev za restart -- sacekaj ga ili ga otkazi")
    pkgs = r["packages"] or []
    key = "id" if r["os_family"] == "windows" else "name"
    allowed = {p.get(key) for p in pkgs}
    selected = None
    if body.packages is not None:
        sel = list(dict.fromkeys(body.packages))
        if not sel:
            raise HTTPException(400, "Nista nije izabrano")
        bad = [p for p in sel if p not in allowed]
        if bad:
            raise HTTPException(400, f"Nije na listi provere: {', '.join(bad[:3])}")
        if len(sel) < len(allowed):
            selected = sel
    try:   # provera imena/ID-ova pre bilo cega
        if r["os_family"] == "windows":
            svc.P.windows_apply_script(rid, selected, "x", "y")
        else:
            svc.P.apply_command(r["os_family"], selected)
    except ValueError as e:
        raise HTTPException(400, str(e))
    needs_approval = bool(r["patch_require_approval"]) and user["role"] != "superadmin"
    await execute(
        """UPDATE patch_runs SET selected=$2, pause_updaters=$3, requested_by=$4, requested_by_name=$5,
                                 requested_at=NOW(), auto_reboot=$6 WHERE id=$1""",
        rid, selected, body.pauseUpdaters and r["os_family"] == "debian", user["id"], user.get("username"),
        body.autoReboot)
    count = len(selected) if selected is not None else len(allowed)
    if needs_approval:
        await execute("UPDATE patch_runs SET status='pending_approval' WHERE id=$1 AND status='available'", rid)
        await svc._update(rid)
        await log_event("patch.apply_requested", user_id=user["id"], username=user.get("username"),
                        tenant_id=tid, ip_address=_ip(req), resource_type="server",
                        resource_id=str(r["server_id"]),
                        details={"name": r["name"], "runId": rid, "count": count, "autoReboot": body.autoReboot})
        return {"status": "pending_approval"}
    await execute("UPDATE patch_runs SET approved_by=$2, approved_by_name=$3 WHERE id=$1",
                  rid, user["id"], user.get("username"))
    await log_event("patch.started", user_id=user["id"], username=user.get("username"),
                    tenant_id=tid, ip_address=_ip(req), resource_type="server",
                    resource_id=str(r["server_id"]), details={"name": r["name"], "runId": rid, "count": count})
    await _begin_apply(rid, "available")
    return {"status": "running"}


@router.post("/{tid}/patching/runs/{rid}/approve")
async def approve_run(tid: str, rid: str, req: Request, user=Depends(get_current_user)):
    if user["role"] != "superadmin":
        raise HTTPException(403, "Samo superadmin odobrava azuriranja")
    r = await fetchrow(
        """SELECT r.status, r.server_id, s.name FROM patch_runs r JOIN servers s ON s.id=r.server_id
           WHERE r.id=$1 AND r.tenant_id=$2""", rid, tid)
    if not r:
        raise HTTPException(404, "Pokretanje nije pronadjeno")
    if r["status"] != "pending_approval":
        raise HTTPException(409, "Ovo azuriranje ne ceka odobrenje")
    await execute("UPDATE patch_runs SET approved_by=$2, approved_by_name=$3 WHERE id=$1",
                  rid, user["id"], user.get("username"))
    await log_event("patch.approved", user_id=user["id"], username=user.get("username"),
                    tenant_id=tid, ip_address=_ip(req), resource_type="server",
                    resource_id=str(r["server_id"]), details={"name": r["name"], "runId": rid})
    await _begin_apply(rid, "pending_approval")
    return {"status": "running"}


@router.post("/{tid}/patching/runs/{rid}/cancel")
async def cancel_run(tid: str, rid: str, req: Request, user=Depends(get_current_user)):
    """Otkazuje proveru koja ceka primenu ili zahtev koji ceka odobrenje.
    Azuriranje koje vec radi se NE prekida (prekinut apt/dpkg kvari bazu paketa)."""
    await check_tenant_perm(tid, user, PERM)
    r = await fetchrow(
        """SELECT r.status, r.server_id, r.requested_by, s.name FROM patch_runs r
           JOIN servers s ON s.id=r.server_id WHERE r.id=$1 AND r.tenant_id=$2""", rid, tid)
    if not r:
        raise HTTPException(404, "Pokretanje nije pronadjeno")
    if r["status"] not in ("available", "pending_approval"):
        raise HTTPException(409, "Moze se otkazati samo provera ili zahtev koji ceka odobrenje")
    rejected = r["status"] == "pending_approval" and user["role"] == "superadmin"
    await execute("""UPDATE patch_runs SET status='cancelled', completed_at=NOW() WHERE id=$1
                     AND status IN ('available','pending_approval')""", rid)
    await svc._update(rid)
    await log_event("patch.rejected" if rejected else "patch.cancelled", user_id=user["id"],
                    username=user.get("username"), tenant_id=tid, ip_address=_ip(req),
                    resource_type="server", resource_id=str(r["server_id"]),
                    details={"name": r["name"], "runId": rid})
    return {"ok": True}


# ── PATCHING_REBOOT_V1: restart posle primene ─────────────────────────────────
async def _reboot_ctx(tid: str, rid: str):
    r = await fetchrow(
        """SELECT r.id, r.status, r.server_id, r.reboot_required, r.reboot_status, r.requested_by,
                  s.name, s.patch_require_approval
           FROM patch_runs r JOIN servers s ON s.id = r.server_id
           WHERE r.id=$1 AND r.tenant_id=$2""", rid, tid)
    if not r:
        raise HTTPException(404, "Pokretanje nije pronadjeno")
    return r


async def _start_reboot(rid: str, server_id, approver: dict):
    busy = await fetchrow(
        """SELECT 1 FROM patch_runs WHERE server_id=$1 AND (status IN ('checking','running')
             OR (reboot_status='rebooting' AND id<>$2))""", server_id, rid)
    if busy:
        raise HTTPException(409, "Na serveru upravo traje provera, azuriranje ili restart")
    row = await fetchrow(
        """UPDATE patch_runs SET reboot_status='rebooting', reboot_approved_by_name=$2, reboot_started_at=NOW()
           WHERE id=$1 AND (reboot_status IS NULL OR reboot_status IN ('pending_approval','failed','done'))
           RETURNING id""", rid, approver.get("username"))
    if not row:
        raise HTTPException(409, "Restart je vec u toku")
    await execute("UPDATE patch_runs SET approved_by=COALESCE(approved_by, $2), "
                  "approved_by_name=COALESCE(approved_by_name, $3) WHERE id=$1",
                  rid, approver["id"], approver.get("username"))
    create_bg_task(svc.run_reboot(rid))


@router.post("/{tid}/patching/runs/{rid}/reboot")
async def reboot_run(tid: str, rid: str, req: Request, user=Depends(get_current_user)):
    """Restart kad server prijavljuje 'treba restart' (posle primene ili vec pri proveri).
    Gde primenu odobrava superadmin, odobrava i restart."""
    await check_tenant_perm(tid, user, PERM)
    r = await _reboot_ctx(tid, rid)
    if r["status"] in ("checking", "running"):
        raise HTTPException(409, "Sacekaj da se zavrsi provera ili azuriranje")
    if not r["reboot_required"] and r["reboot_status"] != "failed":
        raise HTTPException(409, "Server ne prijavljuje da treba restart")
    if r["reboot_status"] in ("pending_approval", "rebooting"):
        raise HTTPException(409, "Restart vec ceka odobrenje ili je u toku")
    await execute("UPDATE patch_runs SET reboot_requested_by_name=$2, reboot_error=NULL WHERE id=$1",
                  rid, user.get("username"))
    if r["patch_require_approval"] and user["role"] != "superadmin":
        await execute("UPDATE patch_runs SET reboot_status='pending_approval' WHERE id=$1", rid)
        await svc._update(rid)
        await log_event("patch.reboot_requested", user_id=user["id"], username=user.get("username"),
                        tenant_id=tid, ip_address=_ip(req), resource_type="server",
                        resource_id=str(r["server_id"]), details={"name": r["name"], "runId": rid})
        return {"status": "pending_approval"}
    await log_event("patch.reboot_requested", user_id=user["id"], username=user.get("username"),
                    tenant_id=tid, ip_address=_ip(req), resource_type="server",
                    resource_id=str(r["server_id"]), details={"name": r["name"], "runId": rid, "direct": True})
    await _start_reboot(rid, r["server_id"], user)
    return {"status": "rebooting"}


@router.post("/{tid}/patching/runs/{rid}/reboot-approve")
async def reboot_approve(tid: str, rid: str, req: Request, user=Depends(get_current_user)):
    if user["role"] != "superadmin":
        raise HTTPException(403, "Samo superadmin odobrava restart")
    r = await _reboot_ctx(tid, rid)
    if r["reboot_status"] != "pending_approval":
        raise HTTPException(409, "Restart ne ceka odobrenje")
    await log_event("patch.reboot_approved", user_id=user["id"], username=user.get("username"),
                    tenant_id=tid, ip_address=_ip(req), resource_type="server",
                    resource_id=str(r["server_id"]), details={"name": r["name"], "runId": rid})
    await _start_reboot(rid, r["server_id"], user)
    return {"status": "rebooting"}


@router.post("/{tid}/patching/runs/{rid}/reboot-cancel")
async def reboot_cancel(tid: str, rid: str, req: Request, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, PERM)
    r = await _reboot_ctx(tid, rid)
    if r["reboot_status"] != "pending_approval":
        raise HTTPException(409, "Moze se otkazati samo restart koji ceka odobrenje")
    await execute("UPDATE patch_runs SET reboot_status=NULL WHERE id=$1 AND reboot_status='pending_approval'", rid)
    await svc._update(rid)
    await log_event("patch.reboot_rejected" if user["role"] == "superadmin" else "patch.reboot_cancelled",
                    user_id=user["id"], username=user.get("username"), tenant_id=tid, ip_address=_ip(req),
                    resource_type="server", resource_id=str(r["server_id"]), details={"name": r["name"], "runId": rid})
    return {"ok": True}


# ── PATCHING_SCHED_V2: zakazani patching (politike, forma kao "Zakazano") ──────
from datetime import datetime as _dt   # noqa: E402
from pydantic import field_validator   # noqa: E402
from app.services import patch_schedule as sched   # noqa: E402


class ScheduleIn(BaseModel):
    name: str
    serverId: str | None = None          # None = svi serveri tenanta
    cronExpression: str
    durationMin: int = 180
    action: str = "check_only"
    autoReboot: bool = False
    pauseUpdaters: bool = False
    maxParallel: int = 2
    notifyOnFailure: bool = True
    notifyAlways: bool = False
    active: bool = True

    @field_validator("name")
    @classmethod
    def _name(cls, v):
        v = (v or "").strip()
        if not v:
            raise ValueError("Naziv je obavezan")
        return v[:100]

    def check(self):
        try:
            sched.make_trigger(self.cronExpression.strip())
        except ValueError as e:
            raise HTTPException(400, str(e))
        self.cronExpression = " ".join(self.cronExpression.split())
        if self.action not in sched.ACTIONS:
            raise HTTPException(400, "Nepoznata akcija")
        if not (15 <= self.durationMin <= 1440):
            raise HTTPException(400, "Trajanje mora biti 15 min do 24 h")
        if not (1 <= self.maxParallel <= 20):
            raise HTTPException(400, "Paralelno: 1 do 20 servera")


async def _sched_out(p) -> dict:
    d = svc._jsonable(p)
    d["server_id"] = str(p["server_id"]) if p["server_id"] else None
    d["server_name"] = p.get("server_name") if hasattr(p, "get") else None
    nr = sched.get_next(str(p["id"])) if p["active"] else None
    d["next_run_at"] = nr.isoformat() if nr else None
    last = await fetchrow(
        """SELECT status, summary, occurrence FROM patch_schedule_runs WHERE schedule_id=$1
           ORDER BY occurrence DESC LIMIT 1""", p["id"])
    if last:
        res = last["summary"] or []
        bad = last["status"] in ("interrupted", "skipped") or any(r.get("result") in ("failed", "skipped") for r in res)
        d["last_status"] = "running" if last["status"] in ("queued", "running") else ("failed" if bad else "done")
    else:
        d["last_status"] = None
    return d


@router.get("/{tid}/patching/schedules")
async def list_schedules(tid: str, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    rows = await fetch(
        """SELECT ps.*, s.name AS server_name FROM patch_schedules ps
           LEFT JOIN servers s ON s.id = ps.server_id
           WHERE ps.tenant_id=$1 ORDER BY ps.created_at""", tid)
    return [await _sched_out(r) for r in rows]


async def _save_schedule(tid: str, pid: str | None, body: ScheduleIn, user: dict, req: Request):
    body.check()
    if body.serverId and not await fetchrow(
            "SELECT 1 FROM servers WHERE id=$1 AND tenant_id=$2 AND active AND os_type = ANY($3::text[])",
            body.serverId, tid, list(svc.PATCHABLE_OS)):
        raise HTTPException(400, "Server ne pripada ovom tenantu ili ne podrzava patching")
    check_only = body.action == "check_only"
    vals = (body.name, body.serverId, body.cronExpression, body.durationMin, body.action,
            body.autoReboot and not check_only, body.pauseUpdaters and not check_only, body.maxParallel,
            body.notifyOnFailure, body.notifyAlways, body.active, user["role"] == "superadmin",
            user.get("username"))
    if pid:
        row = await fetchrow(
            """UPDATE patch_schedules SET name=$3, server_id=$4, cron_expression=$5, duration_min=$6, action=$7,
                      auto_reboot=$8, pause_updaters=$9, max_parallel=$10, notify_on_failure=$11,
                      notify_always=$12, active=$13, set_by_superadmin=$14, updated_by_name=$15, updated_at=NOW()
               WHERE id=$1 AND tenant_id=$2 RETURNING *""", pid, tid, *vals)
        if not row:
            raise HTTPException(404, "Politika nije pronadjena")
    else:
        row = await fetchrow(
            """INSERT INTO patch_schedules (tenant_id, name, server_id, cron_expression, duration_min, action,
                      auto_reboot, pause_updaters, max_parallel, notify_on_failure, notify_always, active,
                      set_by_superadmin, updated_by_name, created_by)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *""",
            tid, *vals, user["id"])
    sched.register(dict(row))
    srv_name = None
    if row["server_id"]:
        srv = await fetchrow("SELECT name FROM servers WHERE id=$1", row["server_id"])
        srv_name = srv["name"] if srv else None
    await log_event("patch.schedule_saved", user_id=user["id"], username=user.get("username"), tenant_id=tid,
                    ip_address=_ip(req), resource_type="patch_schedule", resource_id=str(row["id"]),
                    details={"name": row["name"], "cron": row["cron_expression"],
                             "action": sched.ACTION_LABEL[row["action"]], "autoReboot": row["auto_reboot"],
                             "server": srv_name})
    d = dict(row); d["server_name"] = srv_name
    return await _sched_out(d)


@router.post("/{tid}/patching/schedules")
async def create_schedule(tid: str, body: ScheduleIn, req: Request, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, PERM)
    return await _save_schedule(tid, None, body, user, req)


@router.put("/{tid}/patching/schedules/{pid}")
async def update_schedule(tid: str, pid: str, body: ScheduleIn, req: Request, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, PERM)
    return await _save_schedule(tid, pid, body, user, req)


@router.post("/{tid}/patching/schedules/{pid}/toggle")
async def toggle_schedule(tid: str, pid: str, req: Request, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, PERM)
    row = await fetchrow("""UPDATE patch_schedules SET active = NOT active, updated_at=NOW()
                            WHERE id=$1 AND tenant_id=$2 RETURNING *""", pid, tid)
    if not row:
        raise HTTPException(404, "Politika nije pronadjena")
    sched.register(dict(row))
    await log_event("patch.schedule_toggled", user_id=user["id"], username=user.get("username"), tenant_id=tid,
                    ip_address=_ip(req), resource_type="patch_schedule", resource_id=pid,
                    details={"name": row["name"], "active": row["active"]})
    return {"active": row["active"]}


@router.post("/{tid}/patching/schedules/{pid}/run-now")
async def run_schedule_now(tid: str, pid: str, req: Request, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, PERM)
    row = await fetchrow("SELECT name FROM patch_schedules WHERE id=$1 AND tenant_id=$2", pid, tid)
    if not row:
        raise HTTPException(404, "Politika nije pronadjena")
    srid = await sched.start_run(pid, sched.now_local(), manual=True)
    if not srid:
        raise HTTPException(409, "Politika je upravo pokrenuta -- pokusaj ponovo za minut")
    await log_event("patch.schedule_run_now", user_id=user["id"], username=user.get("username"), tenant_id=tid,
                    ip_address=_ip(req), resource_type="patch_schedule", resource_id=pid, details={"name": row["name"]})
    return {"runId": srid}


@router.delete("/{tid}/patching/schedules/{pid}")
async def delete_schedule(tid: str, pid: str, req: Request, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, PERM)
    row = await fetchrow("DELETE FROM patch_schedules WHERE id=$1 AND tenant_id=$2 RETURNING name", pid, tid)
    if not row:
        raise HTTPException(404, "Politika nije pronadjena")
    sched.unregister(pid)
    await log_event("patch.schedule_deleted", user_id=user["id"], username=user.get("username"), tenant_id=tid,
                    ip_address=_ip(req), resource_type="patch_schedule", resource_id=pid, details={"name": row["name"]})
    return {"ok": True}


class AutomationIn(BaseModel):
    off: bool


@router.put("/{tid}/patching/servers/{sid}/automation")
async def put_automation(tid: str, sid: str, body: AutomationIn, req: Request, user=Depends(get_current_user)):
    """Server bez automatskog patchinga (ni politike tenanta ni sopstvene)."""
    await check_tenant_perm(tid, user, PERM)
    row = await fetchrow("""UPDATE servers SET patch_automation_off=$3 WHERE id=$1 AND tenant_id=$2 AND active
                            RETURNING name""", sid, tid, body.off)
    if not row:
        raise HTTPException(404, "Server nije pronadjen")
    await log_event("patch.automation_changed", user_id=user["id"], username=user.get("username"), tenant_id=tid,
                    ip_address=_ip(req), resource_type="server", resource_id=sid,
                    details={"name": row["name"], "off": body.off})
    return {"ok": True}


@router.get("/{tid}/patching/effective")
async def effective(tid: str, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    return await sched.effective(tid)


@router.get("/{tid}/patching/schedule-runs")
async def list_schedule_runs(tid: str, limit: int = 50, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    rows = await fetch("""SELECT * FROM patch_schedule_runs WHERE tenant_id=$1
                          ORDER BY occurrence DESC, created_at DESC LIMIT $2""", tid, min(max(limit, 1), 200))
    return [svc._jsonable(r) for r in rows]

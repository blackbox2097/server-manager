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


# ── PATCHING_SCHED_V1: prozori odrzavanja, politika, izvrsavanja prozora ──────
from datetime import time as _dtime   # noqa: E402
from pydantic import field_validator   # noqa: E402
from app.services import patch_schedule as sched   # noqa: E402


class WindowIn(BaseModel):
    name: str
    recurrence: str = "weekly"
    weekdays: list[int] = []
    monthWeek: int | None = None
    monthWeekday: int | None = None
    startTime: str = "02:00"
    durationMin: int = 180
    maxParallel: int = 2
    isDefault: bool = False
    active: bool = True

    @field_validator("name")
    @classmethod
    def _name(cls, v):
        v = (v or "").strip()
        if not v:
            raise ValueError("Naziv je obavezan")
        return v[:100]

    @field_validator("startTime")
    @classmethod
    def _time(cls, v):
        try:
            return _dtime.fromisoformat(v.strip()[:5]).strftime("%H:%M")
        except Exception:
            raise ValueError("Vreme pocetka mora biti HH:MM")

    def check(self):
        if self.recurrence not in ("weekly", "monthly"):
            raise HTTPException(400, "Ponavljanje mora biti nedeljno ili mesecno")
        if self.recurrence == "weekly":
            days = sorted(set(self.weekdays))
            if not days or any(d < 1 or d > 7 for d in days):
                raise HTTPException(400, "Izaberi bar jedan dan u nedelji")
            self.weekdays = days
        else:
            if self.monthWeek not in (1, 2, 3, 4, 5) or self.monthWeekday not in range(1, 8):
                raise HTTPException(400, "Za mesecni prozor izaberi koji (prvi..poslednji) i dan u nedelji")
        if not (30 <= self.durationMin <= 1440):
            raise HTTPException(400, "Trajanje mora biti 30 min do 24 h")
        if not (1 <= self.maxParallel <= 20):
            raise HTTPException(400, "Paralelno: 1 do 20 servera")


def _window_out(w) -> dict:
    d = svc._jsonable(w)
    d["start_time"] = str(w["start_time"])[:5]
    d["weekdays"] = list(w["weekdays"] or [])
    d["description"] = sched.describe(dict(w))
    nxt = sched.next_occurrence(dict(w)) if w["active"] else None
    d["next_occurrence"] = nxt.isoformat() if nxt else None
    return d


@router.get("/{tid}/patching/windows")
async def list_windows(tid: str, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    rows = await fetch("SELECT * FROM patch_windows WHERE tenant_id=$1 ORDER BY is_default DESC, name", tid)
    return [_window_out(r) for r in rows]


async def _save_window(tid: str, wid: str | None, body: WindowIn, user: dict, req: Request):
    body.check()
    if body.isDefault:
        await execute("UPDATE patch_windows SET is_default=false WHERE tenant_id=$1 AND is_default AND id IS DISTINCT FROM $2::uuid",
                      tid, wid)
    vals = (body.name, body.recurrence, body.weekdays if body.recurrence == "weekly" else [],
            body.monthWeek if body.recurrence == "monthly" else None,
            body.monthWeekday if body.recurrence == "monthly" else None,
            _dtime.fromisoformat(body.startTime), body.durationMin, body.maxParallel, body.isDefault, body.active)
    if wid:
        row = await fetchrow(
            """UPDATE patch_windows SET name=$3, recurrence=$4, weekdays=$5, month_week=$6, month_weekday=$7,
                      start_time=$8, duration_min=$9, max_parallel=$10, is_default=$11, active=$12
               WHERE id=$1 AND tenant_id=$2 RETURNING *""", wid, tid, *vals)
        if not row:
            raise HTTPException(404, "Prozor nije pronadjen")
    else:
        first = not await fetchrow("SELECT 1 FROM patch_windows WHERE tenant_id=$1", tid)
        row = await fetchrow(
            """INSERT INTO patch_windows (tenant_id, name, recurrence, weekdays, month_week, month_weekday,
                      start_time, duration_min, max_parallel, is_default, active)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *""",
            tid, *vals[:8], vals[8] or first, vals[9])
    await log_event("patch.window_saved", user_id=user["id"], username=user.get("username"), tenant_id=tid,
                    ip_address=_ip(req), resource_type="patch_window", resource_id=str(row["id"]),
                    details={"name": row["name"], "description": sched.describe(dict(row))})
    return _window_out(row)


@router.post("/{tid}/patching/windows")
async def create_window(tid: str, body: WindowIn, req: Request, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, PERM)
    return await _save_window(tid, None, body, user, req)


@router.put("/{tid}/patching/windows/{wid}")
async def update_window(tid: str, wid: str, body: WindowIn, req: Request, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, PERM)
    return await _save_window(tid, wid, body, user, req)


@router.delete("/{tid}/patching/windows/{wid}")
async def delete_window(tid: str, wid: str, req: Request, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, PERM)
    row = await fetchrow("DELETE FROM patch_windows WHERE id=$1 AND tenant_id=$2 RETURNING name", wid, tid)
    if not row:
        raise HTTPException(404, "Prozor nije pronadjen")
    await log_event("patch.window_deleted", user_id=user["id"], username=user.get("username"), tenant_id=tid,
                    ip_address=_ip(req), resource_type="patch_window", resource_id=wid, details={"name": row["name"]})
    return {"ok": True}


class PolicyIn(BaseModel):
    mode: str = "off"
    windowId: str | None = None
    autoReboot: bool = False
    pauseUpdaters: bool = False
    dailyCheck: bool = False
    dailyCheckTime: str = "06:00"


@router.get("/{tid}/patching/policy")
async def get_policy(tid: str, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    row = await fetchrow("SELECT * FROM patch_policies WHERE tenant_id=$1", tid)
    if not row:
        return {"mode": "off", "window_id": None, "auto_reboot": False, "pause_updaters": False,
                "daily_check": False, "daily_check_time": "06:00", "set_by_superadmin": False}
    d = svc._jsonable(row)
    d["window_id"] = str(row["window_id"]) if row["window_id"] else None
    d["daily_check_time"] = str(row["daily_check_time"])[:5]
    return d


@router.put("/{tid}/patching/policy")
async def put_policy(tid: str, body: PolicyIn, req: Request, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, PERM)
    if body.mode not in sched.MODES:
        raise HTTPException(400, "Nepoznat rezim")
    if body.windowId and not await fetchrow("SELECT 1 FROM patch_windows WHERE id=$1 AND tenant_id=$2", body.windowId, tid):
        raise HTTPException(400, "Prozor ne pripada ovom tenantu")
    try:
        dct = _dtime.fromisoformat(body.dailyCheckTime.strip()[:5])
    except Exception:
        raise HTTPException(400, "Vreme dnevne provere mora biti HH:MM")
    sa = user["role"] == "superadmin"
    await execute(
        """INSERT INTO patch_policies (tenant_id, mode, window_id, auto_reboot, pause_updaters, daily_check,
                  daily_check_time, set_by_superadmin, updated_by_name, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())
           ON CONFLICT (tenant_id) DO UPDATE SET mode=$2, window_id=$3, auto_reboot=$4, pause_updaters=$5,
                  daily_check=$6, daily_check_time=$7, set_by_superadmin=$8, updated_by_name=$9, updated_at=NOW()""",
        tid, body.mode, body.windowId, body.autoReboot, body.pauseUpdaters, body.dailyCheck, dct, sa,
        user.get("username"))
    await log_event("patch.policy_updated", user_id=user["id"], username=user.get("username"), tenant_id=tid,
                    ip_address=_ip(req), resource_type="tenant", resource_id=tid,
                    details={"scope": "tenant", "mode": body.mode, "autoReboot": body.autoReboot,
                             "dailyCheck": body.dailyCheck})
    return await get_policy(tid, user)


class ServerPolicyIn(BaseModel):
    mode: str | None = None            # None = nasledi
    windowId: str | None = None
    autoReboot: bool | None = None
    pauseUpdaters: bool | None = None


@router.put("/{tid}/patching/servers/{sid}/policy")
async def put_server_policy(tid: str, sid: str, body: ServerPolicyIn, req: Request, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, PERM)
    if body.mode is not None and body.mode not in sched.MODES:
        raise HTTPException(400, "Nepoznat rezim")
    if body.windowId and not await fetchrow("SELECT 1 FROM patch_windows WHERE id=$1 AND tenant_id=$2", body.windowId, tid):
        raise HTTPException(400, "Prozor ne pripada ovom tenantu")
    row = await fetchrow(
        """UPDATE servers SET patch_mode=$3, patch_window_id=$4, patch_auto_reboot=$5, patch_pause_updaters=$6,
                  patch_policy_by_superadmin=$7
           WHERE id=$1 AND tenant_id=$2 AND active=true RETURNING name""",
        sid, tid, body.mode, body.windowId, body.autoReboot, body.pauseUpdaters, user["role"] == "superadmin")
    if not row:
        raise HTTPException(404, "Server nije pronadjen")
    await log_event("patch.policy_updated", user_id=user["id"], username=user.get("username"), tenant_id=tid,
                    ip_address=_ip(req), resource_type="server", resource_id=sid,
                    details={"scope": "server", "name": row["name"], "mode": body.mode or "nasledjeno",
                             "autoReboot": body.autoReboot})
    return {"ok": True}


@router.get("/{tid}/patching/effective")
async def effective(tid: str, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    return await sched.effective_policies(tid)


@router.get("/{tid}/patching/window-runs")
async def list_window_runs(tid: str, limit: int = 30, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    rows = await fetch("SELECT * FROM patch_window_runs WHERE tenant_id=$1 ORDER BY started_at DESC LIMIT $2",
                       tid, min(max(limit, 1), 200))
    return [svc._jsonable(r) for r in rows]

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


# SCHED_UNIFIED_V1 (3.12.2026): politike (CRUD, pauza, pokreni odmah) su u routers/schedules.py
# (Operacije -> Zakazivanje, kategorija Patching). Ovde ostaju pregled i prekidac po serveru.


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
    rows = await fetch("""SELECT * FROM schedule_runs WHERE tenant_id=$1 AND category='patch'
                          ORDER BY occurrence DESC, created_at DESC LIMIT $2""", tid, min(max(limit, 1), 200))
    return [svc._jsonable(r) for r in rows]

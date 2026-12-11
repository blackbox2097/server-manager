# app/routers/automation.py
# AUTO_EVENTS_V1 (10.12.2026): pravila nad katalogom dogadjaja (services/events.py).
# Pravilo: eventType (iz kataloga) + resourceIds (prazno = svi resursi tog tipa u tenantu)
# + conditions ({threshold} za dogadjaje sa vrednoscu) + actions ([{type, ...}], redom).
# AUTO_EVENTS_V2: conditions.forMinutes ("traje duze od"), .window (dani + od/do), .maxWaitMinutes
# (cekanje na patching/skriptu na serveru); grupe pravila (automation_groups) sa prekidacem.
# AUTO_STEPS_V1: actions = koraci redom (onError, targets po koraku), conditions.maxPerHour,
# zastita destruktivnih akcija (samo superadmin cuva/menja/brise; operater samo ukljucuje/iskljucuje
# kroz /enabled), dugme "Test" (/automation-rules/test -- plan bez izvrsavanja).
import re

import asyncpg
from fastapi import APIRouter, HTTPException, Depends, Request
from pydantic import BaseModel, field_validator
from app.database import fetch, fetchrow
from app.services.auth import get_current_user, check_tenant_perm
from app.services.audit import log_event
from app.services import events

router = APIRouter(prefix="/api/tenants", tags=["automation"])


def _ip(req: Request) -> str | None: return req.client.host if req.client else None


class RuleIn(BaseModel):
    name: str
    eventType: str
    resourceIds: list[str] = []          # prazno = svi resursi tog tipa u tenantu
    conditions: dict = {}
    actions: list[dict] = []
    cooldownMinutes: int = 15
    enabled: bool = True
    groupId: str | None = None

    @field_validator("cooldownMinutes")
    @classmethod
    def check_cooldown(cls, v):
        if v < 0:
            raise ValueError("cooldown ne moze biti negativan")
        return v

    @field_validator("groupId", mode="before")
    @classmethod
    def empty_to_none(cls, v):
        return None if v == "" else v


async def _validate(tid: str, body: RuleIn) -> tuple[str, dict, list]:
    body.name = (body.name or "").strip()[:100]
    if not body.name:
        raise HTTPException(400, "Naziv je obavezan")
    ev = events.EVENTS.get(body.eventType)
    if not ev:
        raise HTTPException(400, "Nepoznat dogadjaj")
    rtype = ev["resource"]
    ids = list(dict.fromkeys(body.resourceIds))
    if ids:
        tbl = events.RESOURCES[rtype]["table"]
        n = await fetch(f"SELECT id FROM {tbl} WHERE tenant_id=$1 AND id = ANY($2::uuid[])", tid, ids)
        if len(n) != len(ids):
            raise HTTPException(400, "Jedan ili vise izabranih resursa ne postoji")
    conds = {}
    if ev.get("value"):
        th = body.conditions.get("threshold")
        lo, hi = ev["value"].get("min", 1), ev["value"].get("max", 100)
        if not isinstance(th, (int, float)) or not (lo <= th <= hi):
            raise HTTPException(400, "Prag mora biti izmedju 1 i 100")
        conds["threshold"] = th
    c = body.conditions or {}
    fm = c.get("forMinutes") or 0
    if fm:
        if not events.durable(ev):
            raise HTTPException(400, "Za ovaj dogadjaj nije moguc uslov 'traje duze od'")
        if not isinstance(fm, int) or not (1 <= fm <= 1440):
            raise HTTPException(400, "Trajanje mora biti od 1 do 1440 min")
        conds["forMinutes"] = fm
    w = c.get("window")
    if w:
        days = sorted(set(w.get("days") or []))
        hm = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
        if (not days or any(d not in range(1, 8) for d in days) or not hm.match(str(w.get("from", "")))
                or not hm.match(str(w.get("to", ""))) or w["from"] == w["to"]):
            raise HTTPException(400, "Neispravan vremenski prozor")
        conds["window"] = {"days": days, "from": w["from"], "to": w["to"]}
    mw = c.get("maxWaitMinutes", events.DEFAULT_MAX_WAIT_MIN)
    if not isinstance(mw, int) or not (1 <= mw <= 240):
        raise HTTPException(400, "Najduze cekanje mora biti od 1 do 240 min")
    conds["maxWaitMinutes"] = mw
    mph = c.get("maxPerHour", events.DEFAULT_MAX_PER_HOUR)
    if not isinstance(mph, int) or not (1 <= mph <= 1000):
        raise HTTPException(400, "Ogranicenje mora biti od 1 do 1000 okidanja na sat")
    conds["maxPerHour"] = mph
    if not body.actions:
        raise HTTPException(400, "Pravilo mora imati bar jednu akciju")
    if len(body.actions) > events.MAX_STEPS:
        raise HTTPException(400, "Previse koraka u pravilu")
    if body.actions[-1].get("type") == "wait":
        raise HTTPException(400, "Korak 'Sacekaj' ne moze biti poslednji")
    acts = []
    for a in body.actions:
        spec = events.ACTIONS.get(a.get("type"))
        if not spec:
            raise HTTPException(400, "Nepoznata akcija")
        a = events.norm_action(a)
        try:
            if spec["targets"]:
                await events.validate_targets(tid, a, ev, spec)
            if spec["validate"]:
                await spec["validate"](tid, a, ev)
        except ValueError as e:
            raise HTTPException(400, str(e))
        acts.append(a)
    if body.groupId and not await fetchrow("SELECT 1 FROM automation_groups WHERE id=$1 AND tenant_id=$2",
                                           body.groupId, tid):
        raise HTTPException(400, "Grupa nije pronadjena")
    return rtype, conds, acts


async def _rows(tid: str, rid: str | None = None) -> list[dict]:
    rows = await fetch(
        """SELECT r.id, r.name, r.event_type, r.resource_type, r.resource_ids, r.conditions, r.actions,
                  r.cooldown_minutes, r.enabled, r.group_id, r.created_at,
                  u.username AS operator_name, g.name AS group_name
             FROM automation_rules r
             LEFT JOIN users u ON u.id = r.operator_id
             LEFT JOIN automation_groups g ON g.id = r.group_id
            WHERE r.tenant_id=$1 AND ($2::uuid IS NULL OR r.id=$2)
            ORDER BY r.created_at DESC""", tid, rid)
    out = [dict(r) for r in rows]
    # imena resursa, skripti i servera izvrsavanja (za prikaz i pretragu)
    by_type: dict[str, set] = {}
    script_ids = set()
    for r in out:
        r["conditions"] = events._j(r["conditions"], {})
        r["actions"] = events.actions_of(r)
        r["resource_ids"] = [str(x) for x in (r["resource_ids"] or [])]
        r["destructive"] = events.is_destructive(r["actions"])
        by_type.setdefault(r["resource_type"], set()).update(r["resource_ids"])
        for a in r["actions"]:
            if a.get("scriptId"):
                script_ids.add(a["scriptId"])
            tt = (events.ACTIONS.get(a.get("type")) or {}).get("targets")
            if tt and isinstance(a.get("targets"), list):
                by_type.setdefault(tt, set()).update(a["targets"])
    names = {}
    for rt, ids in by_type.items():
        names.update(await events.resource_names(rt, list(ids)))
    scripts = {str(x["id"]): x["name"] for x in await fetch(
        "SELECT id, name FROM scripts WHERE id = ANY($1::uuid[])", list(script_ids))} if script_ids else {}
    for r in out:
        r["resource_names"] = [names.get(i, "?") for i in r["resource_ids"]]
        acts = []
        for i, a in enumerate(r["actions"]):
            spec = events.ACTIONS.get(a.get("type")) or {}
            if a.get("scriptId"):
                a["scriptName"] = scripts.get(a["scriptId"])
            if isinstance(a.get("targets"), list):
                a["targetNames"] = [names.get(x, "?") for x in a["targets"]]
            if spec.get("public"):
                a = spec["public"](a)
                a["secretRef"] = f"{r['id']}:{i}"
            acts.append(a)
        r["actions"] = acts
    return out


# ── katalog i resursi ─────────────────────────────────────────────────────────
@router.get("/{tid}/automation/catalog")
async def get_catalog(tid: str, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    return events.catalog()


@router.get("/{tid}/automation/resources/{rtype}")
async def get_resources(tid: str, rtype: str, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    return await events.list_resources(tid, rtype)


@router.get("/{tid}/automation/events")
async def list_events(tid: str, limit: int = 100, offset: int = 0, eventType: str | None = None,
                      user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    rows = await fetch(
        """SELECT id, occurred_at, event_type, resource_type, resource_id, resource_name, data, results
             FROM automation_events
            WHERE tenant_id=$1 AND ($2::text IS NULL OR event_type=$2)
            ORDER BY occurred_at DESC LIMIT $3 OFFSET $4""",
        tid, eventType, min(limit, 500), offset)
    out = []
    for r in rows:
        d = dict(r)
        d["data"] = events._j(d["data"], {})
        d["results"] = events._j(d["results"], [])
        out.append(d)
    return out


# ── grupe (AUTO_EVENTS_V2) ───────────────────────────────────────────────────
class GroupIn(BaseModel):
    name: str
    color: str | None = None
    enabled: bool = True


@router.get("/{tid}/automation-groups")
async def list_groups(tid: str, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    rows = await fetch(
        """SELECT g.id, g.name, g.color, g.enabled, g.created_at,
                  (SELECT count(*) FROM automation_rules r WHERE r.group_id = g.id) AS rule_count
             FROM automation_groups g WHERE g.tenant_id=$1 ORDER BY g.name""", tid)
    return [dict(r) for r in rows]


async def _save_group(tid: str, gid: str | None, body: GroupIn, req: Request, user: dict):
    await check_tenant_perm(tid, user, "perm_scripts_manage")
    name = (body.name or "").strip()[:60]
    if not name:
        raise HTTPException(400, "Naziv je obavezan")
    color = body.color if body.color and re.match(r"^#[0-9a-fA-F]{6}$", body.color) else None
    try:
        if gid:
            row = await fetchrow("""UPDATE automation_groups SET name=$3, color=$4, enabled=$5
                                    WHERE id=$1 AND tenant_id=$2 RETURNING id, name, enabled""",
                                 gid, tid, name, color, body.enabled)
            if not row:
                raise HTTPException(404, "Grupa nije pronadjena")
        else:
            row = await fetchrow("""INSERT INTO automation_groups (tenant_id, name, color, enabled)
                                    VALUES ($1,$2,$3,$4) RETURNING id, name, enabled""", tid, name, color, body.enabled)
    except asyncpg.UniqueViolationError:
        raise HTTPException(409, "Grupa sa tim nazivom vec postoji")
    await log_event("automation.group_update" if gid else "automation.group_create", user_id=user["id"],
                    username=user.get("username"), tenant_id=tid, ip_address=_ip(req),
                    resource_type="automation_group", resource_id=str(row["id"]),
                    details={"name": row["name"], "enabled": row["enabled"]})
    return dict(row)


@router.post("/{tid}/automation-groups", status_code=201)
async def create_group(tid: str, body: GroupIn, req: Request, user=Depends(get_current_user)):
    return await _save_group(tid, None, body, req, user)


@router.put("/{tid}/automation-groups/{gid}")
async def update_group(tid: str, gid: str, body: GroupIn, req: Request, user=Depends(get_current_user)):
    return await _save_group(tid, gid, body, req, user)


@router.delete("/{tid}/automation-groups/{gid}")
async def delete_group(tid: str, gid: str, req: Request, user=Depends(get_current_user)):
    """Pravila grupe ostaju (prelaze u 'Bez grupe')."""
    await check_tenant_perm(tid, user, "perm_scripts_manage")
    row = await fetchrow("DELETE FROM automation_groups WHERE id=$1 AND tenant_id=$2 RETURNING name", gid, tid)
    if not row:
        raise HTTPException(404, "Grupa nije pronadjena")
    await log_event("automation.group_delete", user_id=user["id"], username=user.get("username"),
                    tenant_id=tid, ip_address=_ip(req), resource_type="automation_group",
                    resource_id=gid, details={"name": row["name"]})
    return {"ok": True}


# ── pravila ───────────────────────────────────────────────────────────────────
@router.get("/{tid}/automation-rules")
async def list_rules(tid: str, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    return await _rows(tid)


async def _guard_destructive(tid: str, rid: str | None, acts: list | None, user: dict):
    """Pravilo sa restartom/gasenjem (destructive akcija) cuva, menja i brise samo superadmin."""
    if user["role"] == "superadmin":
        return
    old = await fetchrow("SELECT actions FROM automation_rules WHERE id=$1 AND tenant_id=$2", rid, tid) if rid else None
    if events.is_destructive(acts or []) or (old and events.is_destructive(events.actions_of(old))):
        raise HTTPException(403, "Pravilo sa restartom ili gasenjem moze da menja samo superadmin")


async def _save(tid: str, rid: str | None, body: RuleIn, req: Request, user: dict):
    await check_tenant_perm(tid, user, "perm_scripts_manage")
    rtype, conds, acts = await _validate(tid, body)
    await _guard_destructive(tid, rid, acts, user)
    vals = (body.name, body.eventType, rtype, list(dict.fromkeys(body.resourceIds)), conds,
            acts, body.cooldownMinutes, body.enabled, body.groupId)
    if rid:
        row = await fetchrow(
            """UPDATE automation_rules SET name=$3, event_type=$4, resource_type=$5, resource_ids=$6::uuid[],
                      conditions=$7::jsonb, actions=$8::jsonb, cooldown_minutes=$9, enabled=$10, group_id=$11
                WHERE id=$1 AND tenant_id=$2 RETURNING id, name""", rid, tid, *vals)
        if not row:
            raise HTTPException(404, "Pravilo nije pronadjeno")
    else:
        row = await fetchrow(
            """INSERT INTO automation_rules (tenant_id, operator_id, name, event_type, resource_type,
                      resource_ids, conditions, actions, cooldown_minutes, enabled, group_id)
               VALUES ($1,$2,$3,$4,$5,$6::uuid[],$7::jsonb,$8::jsonb,$9,$10,$11) RETURNING id, name""",
            tid, user["id"], *vals)
    await log_event("automation.rule_update" if rid else "automation.rule_create",
                    user_id=user["id"], username=user.get("username"), tenant_id=tid, ip_address=_ip(req),
                    resource_type="automation_rule", resource_id=str(row["id"]),
                    details={"name": body.name, "eventType": body.eventType, "enabled": body.enabled})
    return (await _rows(tid, str(row["id"])))[0]


@router.post("/{tid}/automation-rules", status_code=201)
async def create_rule(tid: str, body: RuleIn, req: Request, user=Depends(get_current_user)):
    return await _save(tid, None, body, req, user)


@router.put("/{tid}/automation-rules/{rid}")
async def update_rule(tid: str, rid: str, body: RuleIn, req: Request, user=Depends(get_current_user)):
    return await _save(tid, rid, body, req, user)


class EnabledIn(BaseModel):
    enabled: bool


@router.put("/{tid}/automation-rules/{rid}/enabled")
async def set_rule_enabled(tid: str, rid: str, body: EnabledIn, req: Request, user=Depends(get_current_user)):
    """Prekidac u listi -- jedino sto operater sme kod pravila sa destruktivnom akcijom."""
    await check_tenant_perm(tid, user, "perm_scripts_manage")
    row = await fetchrow("UPDATE automation_rules SET enabled=$3 WHERE id=$1 AND tenant_id=$2 RETURNING id, name, event_type",
                         rid, tid, body.enabled)
    if not row:
        raise HTTPException(404, "Pravilo nije pronadjeno")
    await log_event("automation.rule_update", user_id=user["id"], username=user.get("username"), tenant_id=tid,
                    ip_address=_ip(req), resource_type="automation_rule", resource_id=rid,
                    details={"name": row["name"], "eventType": row["event_type"], "enabled": body.enabled})
    return {"ok": True, "enabled": body.enabled}


@router.post("/{tid}/automation-rules/test")
async def test_rule(tid: str, body: RuleIn, user=Depends(get_current_user)):
    """Dugme "Test": sta bi pravilo izvrsilo, kojim redom i na kojim serverima -- bez izvrsavanja."""
    await check_tenant_perm(tid, user, "perm_scripts_manage")
    rtype, conds, acts = await _validate(tid, body)
    ids = list(dict.fromkeys(body.resourceIds))
    if ids:
        names = await events.resource_names(rtype, ids)
        scope = [names.get(i, "?") for i in ids]
    else:
        scope = [x["name"] for x in await events.list_resources(tid, rtype)]
    return {"resourceType": rtype, "scope": scope, "allResources": not ids, "conditions": conds,
            "steps": await events.describe_steps(tid, acts)}


@router.delete("/{tid}/automation-rules/{rid}")
async def delete_rule(tid: str, rid: str, req: Request, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, "perm_scripts_manage")
    await _guard_destructive(tid, rid, None, user)
    row = await fetchrow(
        "DELETE FROM automation_rules WHERE id=$1 AND tenant_id=$2 RETURNING id, name", rid, tid)
    if not row:
        raise HTTPException(404, "Pravilo nije pronadjeno")
    await log_event("automation.rule_delete", user_id=user["id"], username=user.get("username"),
                    tenant_id=tid, ip_address=_ip(req),
                    resource_type="automation_rule", resource_id=rid, details={"name": row["name"]})
    return {"ok": True}


# ── Odvojena istorija automatizovanih izvrsavanja ───────────────────────────

@router.get("/{tid}/automation-rules/history")
async def list_automation_history(tid: str, limit: int = 20, offset: int = 0,
                                   user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    rows = await fetch(
        """SELECT e.id, e.script_name, e.status, e.server_count,
                  e.success_count, e.error_count, e.started_at, e.finished_at,
                  e.rule_id, r.name AS rule_name, r.event_type
           FROM executions e
           LEFT JOIN automation_rules r ON r.id = e.rule_id
           WHERE e.tenant_id=$1 AND e.trigger_source='automation'
           ORDER BY e.started_at DESC LIMIT $2 OFFSET $3""",
        tid, min(limit, 100), offset)
    return [dict(r) for r in rows]


@router.get("/{tid}/automation-rules/history/{eid}")
async def get_automation_execution(tid: str, eid: str, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    e = await fetchrow(
        """SELECT e.*, r.name AS rule_name, r.event_type
           FROM executions e
           LEFT JOIN automation_rules r ON r.id = e.rule_id
           WHERE e.id=$1 AND e.tenant_id=$2 AND e.trigger_source='automation'""", eid, tid)
    if not e:
        return None
    results = await fetch(
        "SELECT * FROM execution_results WHERE execution_id=$1 ORDER BY server_name", eid)
    return dict(e) | {"results": [dict(r) for r in results]}

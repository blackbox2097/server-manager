# app/services/events.py -- AUTO_EVENTS_V1 (10.12.2026)
# Katalog dogadjaja + emit + obrada pravila automatizacije.
#
# UGOVOR ZA MODUL (postojeci ili buduci) -- automatizacija ne zna unapred koji moduli postoje:
#   1. register_resource("tip", table="tabela", label="…", delete_action="tip.delete")
#        tip resursa na koji se pravilo moze ograniciti (izbor "izabrani resursi" u formi)
#   2. register_event("tip.dogadjaj", resource="tip", label="…", value={"unit": "%"} | None,
#                     audit=True, persist=True)
#        audit=True  -> dogadjaj nastaje SAM kad modul upise tu akciju kroz audit.log_event()
#        audit=False -> modul zove emit(...) direktno (npr. merenja, koja ne idu u audit)
#        persist=False -> ne cuva se u istoriji, osim kad neko pravilo okine (merenja)
#   3. register_action("tip", label="…", run=async fn(rule, action, ev) -> dict,
#                      validate=async fn(tid, action, ev_def) (ValueError = greska),
#                      refs={"script.delete": "scriptId"})
#        refs: kad se u auditu pojavi brisanje objekta na koji akcija pokazuje, pravilo se brise
# Brisanje resursa (njegov delete_action u auditu) sklanja ga iz obuhvata pravila; pravilo kome
# je to bio jedini resurs brise se (kao patching politike, PATCH_MULTI_V1).
# Registracije postojecih modula su u event_catalog.py; nov modul moze da registruje i u svom
# fajlu (dovoljno je da se fajl ucitava pri startu).
import asyncio
import json
import logging
from datetime import datetime, timezone, timedelta

from app.database import fetch, fetchrow, execute
from app.services.bgtasks import create_bg_task

logger = logging.getLogger(__name__)

EVENTS: dict[str, dict] = {}
RESOURCES: dict[str, dict] = {}
ACTIONS: dict[str, dict] = {}


# ── registar ──────────────────────────────────────────────────────────────────
def register_resource(rtype: str, table: str, label: str, delete_action: str | None = None,
                      where: str = ""):
    RESOURCES[rtype] = {"type": rtype, "table": table, "label": label,
                        "delete_action": delete_action, "where": where}


def register_event(etype: str, resource: str, label: str, value: dict | None = None,
                   audit: bool = True, persist: bool = True):
    EVENTS[etype] = {"type": etype, "resource": resource, "label": label, "value": value,
                     "audit": audit, "persist": persist}


def register_action(atype: str, label: str, run, validate=None, refs: dict | None = None):
    ACTIONS[atype] = {"type": atype, "label": label, "run": run, "validate": validate,
                      "refs": refs or {}}


def catalog() -> dict:
    """Za frontend (forma pravila, filteri, istorija)."""
    return {
        "events": [{k: v for k, v in e.items() if k in ("type", "resource", "label", "value")}
                   for e in EVENTS.values()],
        "resources": [{"type": r["type"], "label": r["label"]} for r in RESOURCES.values()],
        "actions": [{"type": a["type"], "label": a["label"]} for a in ACTIONS.values()],
    }


async def list_resources(tid: str, rtype: str) -> list[dict]:
    r = RESOURCES.get(rtype)
    if not r:
        return []
    rows = await fetch(f"SELECT id, name FROM {r['table']} WHERE tenant_id=$1 {r['where']} ORDER BY name", tid)
    return [{"id": str(x["id"]), "name": x["name"]} for x in rows]


async def resource_names(rtype: str, ids: list) -> dict:
    r = RESOURCES.get(rtype)
    if not r or not ids:
        return {}
    rows = await fetch(f"SELECT id, name FROM {r['table']} WHERE id = ANY($1::uuid[])", [str(i) for i in ids])
    return {str(x["id"]): x["name"] for x in rows}


def _j(v, default):
    if v is None:
        return default
    return json.loads(v) if isinstance(v, str) else v


# ── ulaz: audit i emit ────────────────────────────────────────────────────────
def on_audit(action: str, tenant_id, resource_type, resource_id, details: dict | None):
    """Zove ga audit.log_event posle upisa. Nikad ne baca izuzetak."""
    try:
        if not tenant_id:
            return
        d = details or {}
        deleted = [r for r in RESOURCES.values() if r["delete_action"] == action]
        refs = [(a, f) for a in ACTIONS.values() for act, f in a["refs"].items() if act == action]
        if deleted or refs:
            create_bg_task(_purge(action, str(tenant_id), resource_type, resource_id, d.get("name"),
                                  [r["type"] for r in deleted], refs))
            return
        ev = EVENTS.get(action)
        if ev and ev["audit"] and not d.get("patching"):   # PATCHING_V1: utisano tokom patchinga
            emit(action, tenant_id, resource_type, resource_id, d.get("name"), d)
    except Exception as e:
        logger.warning(f"events.on_audit({action}): {e}")


def emit(event_type: str, tenant_id, resource_type: str | None, resource_id,
         resource_name: str | None = None, data: dict | None = None):
    """Prijava dogadjaja. Ne blokira pozivaoca -- obrada ide u pozadini."""
    if event_type not in EVENTS:
        logger.warning(f"Nepoznat dogadjaj {event_type} -- nije registrovan (events.register_event)")
        return
    create_bg_task(_process({
        "type": event_type, "tenant_id": str(tenant_id), "resource_type": resource_type,
        "resource_id": str(resource_id) if resource_id else None,
        "resource_name": resource_name, "data": data or {},
    }))


# ── obrada ────────────────────────────────────────────────────────────────────
async def _cooldown_ok(rule_id: str, rid: str | None, minutes: int) -> bool:
    if not rid or not minutes:
        return True
    row = await fetchrow("SELECT last_run_at FROM automation_last_run WHERE rule_id=$1 AND server_id=$2",
                         rule_id, rid)
    return not row or datetime.now(timezone.utc) - row["last_run_at"] >= timedelta(minutes=minutes)


async def _mark_run(rule_id: str, rid: str | None):
    if rid:
        await execute(
            """INSERT INTO automation_last_run (rule_id, server_id, last_run_at) VALUES ($1, $2, NOW())
               ON CONFLICT (rule_id, server_id) DO UPDATE SET last_run_at=NOW()""", rule_id, rid)


def _condition_miss(ev_def: dict, conds: dict, data: dict) -> str | None:
    if ev_def.get("value") and conds.get("threshold") is not None:
        v = data.get("value")
        if v is None or v < conds["threshold"]:
            return f"{v} < {conds['threshold']}"
    return None


async def _run_actions(rule: dict, actions: list, ev: dict) -> list[dict]:
    steps = []
    for a in actions:
        spec = ACTIONS.get(a.get("type"))
        if not spec:
            steps.append({"type": a.get("type"), "ok": False, "error": "Nepoznata akcija"})
            break
        try:
            res = await spec["run"](rule, a, ev) or {}
        except Exception as e:
            logger.warning(f"Automatizacija '{rule['name']}': akcija {a.get('type')} pukla: {e}")
            res = {"ok": False, "error": str(e)[:300]}
        steps.append({"type": a.get("type"), **res})
        if not res.get("ok"):
            break                          # faza 3: izbor "nastavi pri neuspehu" po koraku
    return steps


async def _process(ev: dict):
    try:
        ev_def = EVENTS[ev["type"]]
        if ev["resource_id"] and not ev["resource_name"] and ev["resource_type"]:
            ev["resource_name"] = (await resource_names(ev["resource_type"], [ev["resource_id"]])).get(ev["resource_id"])
        rules = await fetch(
            """SELECT r.* FROM automation_rules r LEFT JOIN automation_groups g ON g.id = r.group_id
                WHERE r.tenant_id=$1 AND r.event_type=$2 AND r.enabled AND (g.id IS NULL OR g.enabled)
                  AND (cardinality(r.resource_ids) = 0 OR $3::uuid = ANY(r.resource_ids))
                ORDER BY r.name""", ev["tenant_id"], ev["type"], ev["resource_id"])
        results, to_fire = [], []
        for r in rules:
            r = dict(r)
            base = {"ruleId": str(r["id"]), "ruleName": r["name"]}
            miss = _condition_miss(ev_def, _j(r["conditions"], {}), ev["data"])
            if miss:
                results.append({**base, "result": "condition", "reason": miss})
            elif not await _cooldown_ok(str(r["id"]), ev["resource_id"], r["cooldown_minutes"]):
                results.append({**base, "result": "cooldown"})
            else:
                await _mark_run(str(r["id"]), ev["resource_id"])   # pre izvrsavanja: sledeci poll ne okida duplo
                res = {**base, "result": "running"}
                results.append(res)
                to_fire.append((r, res))
        if not (ev_def["persist"] or to_fire):
            return
        row = await fetchrow(
            """INSERT INTO automation_events (tenant_id, event_type, resource_type, resource_id,
                                              resource_name, data, results)
               VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb) RETURNING id""",
            ev["tenant_id"], ev["type"], ev["resource_type"], ev["resource_id"], ev["resource_name"],
            json.loads(json.dumps(ev["data"], default=str)), results)
        if not to_fire:
            return

        async def fire(r, res):
            steps = await _run_actions(r, _j(r["actions"], []), ev)
            res["steps"] = steps
            res["result"] = "fired" if steps and all(s.get("ok") for s in steps) else "error"
        await asyncio.gather(*(fire(r, res) for r, res in to_fire), return_exceptions=True)
        for _, res in to_fire:
            if res["result"] == "running":
                res["result"] = "error"
        await execute("UPDATE automation_events SET results=$2::jsonb WHERE id=$1", row["id"], results)
    except Exception as e:
        logger.warning(f"Obrada dogadjaja {ev.get('type')} nije uspela: {e}")


# ── brisanje resursa / objekata na koje pravila pokazuju ─────────────────────
async def _purge(action, tid, resource_type, rid, name, rtypes: list, refs: list):
    if not rid:
        return
    from app.services.audit import log_event
    dropped = []
    try:
        for rt in rtypes:
            dropped += await fetch(
                """DELETE FROM automation_rules WHERE tenant_id=$1 AND resource_type=$2
                     AND resource_ids = ARRAY[$3::uuid] RETURNING id, name""", tid, rt, rid)
            await execute("""UPDATE automation_rules SET resource_ids = array_remove(resource_ids, $2::uuid)
                              WHERE tenant_id=$1 AND $2::uuid = ANY(resource_ids)""", tid, rid)
            await execute("DELETE FROM automation_last_run WHERE server_id=$1", rid)
        for spec, field in refs:
            dropped += await fetch(
                """DELETE FROM automation_rules WHERE tenant_id=$1
                     AND actions @> jsonb_build_array(jsonb_build_object('type', $2::text, $3::text, $4::text))
                   RETURNING id, name""", tid, spec["type"], field, rid)
    except Exception as e:
        logger.warning(f"Ciscenje pravila posle {action}: {e}")
        return
    seen = set()
    for d in dropped:
        if d["id"] in seen:
            continue
        seen.add(d["id"])
        await log_event("automation.rule_delete", tenant_id=tid, resource_type="automation_rule",
                        resource_id=str(d["id"]), details={"name": d["name"], "deletedWith": name or rid})


from app.services import event_catalog  # noqa: E402,F401  -- registracije postojecih modula

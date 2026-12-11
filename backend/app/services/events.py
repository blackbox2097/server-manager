# app/services/events.py -- AUTO_EVENTS_V1 (10.12.2026), faza 2: AUTO_EVENTS_V2, faza 3a: AUTO_STEPS_V1
# Katalog dogadjaja + emit + obrada pravila automatizacije.
#
# UGOVOR ZA MODUL (postojeci ili buduci) -- automatizacija ne zna unapred koji moduli postoje:
#   1. register_resource("tip", table="tabela", label="…", delete_action="tip.delete")
#        tip resursa na koji se pravilo moze ograniciti (izbor "izabrani resursi" u formi)
#   2. register_event("tip.dogadjaj", resource="tip", label="…", value={"unit": "%"} | None,
#                     audit=True, persist=True, cancel_by=[...], state=("kolona", [vrednosti]))
#        audit=True  -> dogadjaj nastaje SAM kad modul upise tu akciju kroz audit.log_event()
#        audit=False -> modul zove emit(...) direktno (npr. merenja, koja ne idu u audit)
#        persist=False -> ne cuva se u istoriji, osim kad neko pravilo okine ili ceka (merenja)
#        cancel_by -> dogadjaji koji ponistavaju "traje duze od N min" (npr. oporavak)
#        state     -> kolona tabele resursa i vrednosti koje znace "i dalje traje" (provera pri isteku)
#        Uslov "traje N min" je moguc za dogadjaj sa cancel_by ili sa vrednoscu (merenje ispod
#        praga ponistava cekanje).
#   3. register_action("tip", label="…", run=async fn(rule, action, ev) -> dict,
#                      validate=async fn(tid, action, ev_def) (ValueError = greska),
#                      refs={"script.delete": "scriptId"},
#                      busy=async fn(tid, action, ev) -> razlog | None,
#                      targets="server", destructive=False, describe=async fn(tid, action) -> dict,
#                      public=fn(action) -> dict)
#        run vraca {"ok": bool, "error": "…", ...} -- upisuje se kao ishod koraka
#        refs: kad se u auditu pojavi brisanje objekta na koji akcija pokazuje, pravilo se brise
#        busy: akcija mora da saceka (npr. patching ili druga skripta na serveru) -- ceka se
#              kroz deljeni scheduler najvise conditions.maxWaitMinutes (podrazumevano 30)
#        targets: tip resursa na kome se korak izvrsava; action["targets"] = "event" (resurs
#              dogadjaja) ili lista id-jeva (step_targets). Brisanje resursa ga sklanja iz liste;
#              pravilo ciji korak ostane bez cilja brise se.
#        destructive: pravilo sa takvom akcijom (restart, gasenje) cuva/menja/brise samo superadmin,
#              operater ga samo ukljucuje/iskljucuje.
#        describe: podaci koraka za dugme "Test" (sta bi se izvrsilo, bez izvrsavanja), npr. {"detail": "…"}.
#        public: oblik akcije za API -- tajne (npr. URL webhook-a) se cuvaju sifrovane u validate i
#              ne vracaju se; pri izmeni/kopiji forma salje secretRef ("pravilo:korak") i prazno
#              polje = zadrzi sacuvanu vrednost (secret_source).
#
# KORACI (AUTO_STEPS_V1): actions je lista koraka koji se izvrsavaju redom; po koraku onError
# "stop" (podrazumevano) ili "continue". Ugradjeni korak "wait" (minutes) pauzira pravilo kroz
# deljeni scheduler (automation_pending kind='step', progress = sledeci korak + ishodi + koraci).
# conditions.maxPerHour (podrazumevano 10): pravilo okida najvise toliko puta na sat.
# Brisanje resursa (njegov delete_action u auditu) sklanja ga iz obuhvata pravila; pravilo kome
# je to bio jedini resurs brise se (kao patching politike, PATCH_MULTI_V1).
#
# CEKANJA (AUTO_EVENTS_V2): "traje N min" i cekanje na zauzet server su redovi automation_pending
# + jednokratni posao u DELJENOM APScheduler-u (services/schedules.py: run_at/cancel_job), isti
# koji koriste zakazane skripte i patching. Posle restarta: recover_pending() (iz load_all).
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
DEFAULT_MAX_WAIT_MIN = 30
DEFAULT_MAX_PER_HOUR = 10
WAIT_RETRY_SEC = 60
MAX_STEPS = 20
STARTED_AT = datetime.now(timezone.utc)   # ishodi "u toku" stariji od ovoga su prekinuti restartom


# ── registar ──────────────────────────────────────────────────────────────────
def register_resource(rtype: str, table: str, label: str, delete_action: str | None = None,
                      where: str = ""):
    RESOURCES[rtype] = {"type": rtype, "table": table, "label": label,
                        "delete_action": delete_action, "where": where}


def register_event(etype: str, resource: str, label: str, value: dict | None = None,
                   audit: bool = True, persist: bool = True, cancel_by: list | None = None,
                   state: tuple | None = None):
    EVENTS[etype] = {"type": etype, "resource": resource, "label": label, "value": value,
                     "audit": audit, "persist": persist, "cancel_by": cancel_by or [], "state": state}


def register_action(atype: str, label: str, run, validate=None, refs: dict | None = None, busy=None,
                    targets: str | None = None, destructive: bool = False, describe=None, public=None):
    ACTIONS[atype] = {"type": atype, "label": label, "run": run, "validate": validate,
                      "refs": refs or {}, "busy": busy, "targets": targets, "destructive": destructive,
                      "describe": describe, "public": public}


def norm_action(a: dict) -> dict:
    """AUTO_STEPS_V1: stari oblik skripte (runOn) -> targets; onError podrazumevano 'stop'."""
    a = dict(a)
    if "runOn" in a:
        ro = a.pop("runOn")
        a.setdefault("targets", "event" if ro in (None, "", "event") else [str(ro)])
    spec = ACTIONS.get(a.get("type"))
    if spec and spec["targets"]:
        a.setdefault("targets", "event")
    a["onError"] = "continue" if a.get("onError") == "continue" else "stop"
    return a


def actions_of(rule: dict) -> list[dict]:
    return [norm_action(a) for a in _j(rule["actions"], [])]


def step_targets(a: dict, ev: dict) -> list[str]:
    """Resursi (id) na kojima se korak izvrsava: 'event' = resurs dogadjaja, ako je istog tipa."""
    spec = ACTIONS.get(a.get("type")) or {}
    t = a.get("targets", "event")
    if t == "event":
        return [ev["resource_id"]] if ev.get("resource_id") and ev.get("resource_type") == spec.get("targets") else []
    return [str(x) for x in (t or [])]


def is_destructive(actions: list) -> bool:
    return any((ACTIONS.get(a.get("type")) or {}).get("destructive") for a in actions or [])


async def validate_targets(tid: str, a: dict, ev_def: dict, spec: dict):
    t = a.get("targets", "event")
    if t == "event":
        if ev_def["resource"] != spec["targets"]:
            raise ValueError("Dogadjaj nije na serveru -- izaberi servere na kojima se korak izvrsava")
        a["targets"] = "event"
        return
    ids = list(dict.fromkeys(str(x) for x in (t or []) if x))
    if not ids:
        raise ValueError("Izaberi bar jedan server za korak")
    r = RESOURCES[spec["targets"]]
    n = await fetch(f"SELECT id FROM {r['table']} WHERE tenant_id=$1 AND id = ANY($2::uuid[]) {r['where']}", tid, ids)
    if len(n) != len(ids):
        raise ValueError("Jedan ili vise izabranih servera ne postoji")
    a["targets"] = ids


async def secret_source(tid: str, ref: str | None, atype: str) -> dict | None:
    """Sacuvana akcija (pravilo:indeks) iz istog tenanta -- izvor tajni pri izmeni/kopiji pravila."""
    try:
        rule_id, idx = str(ref or "").split(":")
        row = await fetchrow("SELECT actions FROM automation_rules WHERE id=$1 AND tenant_id=$2", rule_id, tid)
        a = _j(row["actions"], [])[int(idx)] if row else None
    except Exception:
        return None
    return a if a and a.get("type") == atype else None


async def describe_steps(tid: str, actions: list) -> list[dict]:
    """Dugme "Test": sta bi pravilo izvrsilo, kojim redom i gde -- bez izvrsavanja."""
    out = []
    for i, a in enumerate(actions):
        spec = ACTIONS.get(a.get("type")) or {}
        d = {"n": i + 1, "type": a.get("type"), "onError": a.get("onError", "stop")}
        if a.get("type") == "wait":
            d["minutes"] = a.get("minutes")
        if spec.get("describe"):
            d.update(await spec["describe"](tid, a) or {})
        if spec.get("targets"):
            t = a.get("targets", "event")
            if t == "event":
                d["targets"] = "event"
            else:
                names = await resource_names(spec["targets"], t)
                d["targets"] = [names.get(x, "?") for x in t]
        out.append(d)
    return out


def durable(ev_def: dict) -> bool:
    """Da li dogadjaj moze da ima uslov 'traje duze od N min'."""
    return bool(ev_def.get("cancel_by") or ev_def.get("value"))


def catalog() -> dict:
    """Za frontend (forma pravila, filteri, istorija)."""
    return {
        "events": [{"type": e["type"], "resource": e["resource"], "label": e["label"],
                    "value": e["value"], "durable": durable(e)} for e in EVENTS.values()],
        "resources": [{"type": r["type"], "label": r["label"]} for r in RESOURCES.values()],
        "actions": [{"type": a["type"], "label": a["label"], "targets": a["targets"],
                     "destructive": a["destructive"]} for a in ACTIONS.values()],
        "defaultMaxWait": DEFAULT_MAX_WAIT_MIN,
        "defaultMaxPerHour": DEFAULT_MAX_PER_HOUR,
        "maxSteps": MAX_STEPS,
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


# ── uslovi ────────────────────────────────────────────────────────────────────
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


def _value_miss(ev_def: dict, conds: dict, data: dict) -> str | None:
    if ev_def.get("value") and conds.get("threshold") is not None:
        v = data.get("value")
        if v is None or v < conds["threshold"]:
            return f"{v} < {conds['threshold']}"
    return None


def _window_miss(conds: dict) -> str | None:
    """Vremenski prozor u zoni schedulera. days: 1=pon..7=ned; from/to 'HH:MM' (to < from = preko ponoci)."""
    w = conds.get("window")
    if not w:
        return None
    from app.services import schedules as core
    now = core.now_local()
    days = w.get("days") or [1, 2, 3, 4, 5, 6, 7]
    hm = now.strftime("%H:%M")
    f, t = w.get("from") or "00:00", w.get("to") or "24:00"
    if f <= t:
        in_time, day = f <= hm < t, now.isoweekday()
    else:                                   # preko ponoci: deo posle ponoci pripada danu pocetka
        in_time = hm >= f or hm < t
        day = now.isoweekday() if hm >= f else (now - timedelta(days=1)).isoweekday()
    return None if (in_time and day in days) else "window"


async def _state_ok(ev_def: dict, rtype: str | None, rid: str | None) -> bool:
    st = ev_def.get("state")
    res = RESOURCES.get(rtype or "")
    if not st or not res or not rid:
        return True
    col, vals = st
    row = await fetchrow(f"SELECT {col} AS v FROM {res['table']} WHERE id=$1", rid)
    return bool(row) and row["v"] in vals


async def _busy(rule: dict, ev: dict) -> str | None:
    for a in actions_of(rule):
        spec = ACTIONS.get(a.get("type"))
        if spec and spec["busy"]:
            why = await spec["busy"](ev["tenant_id"], a, ev)
            if why:
                return why
    return None


# ── koraci (AUTO_STEPS_V1) ───────────────────────────────────────────────────
async def _rate_ok(rule_id: str, limit: int) -> bool:
    """Najvise `limit` okidanja pravila u poslednjih sat vremena (stiti od lavine, npr. pad tenanta)."""
    await execute("DELETE FROM automation_fires WHERE rule_id=$1 AND fired_at < NOW() - interval '1 hour'", rule_id)
    row = await fetchrow("SELECT count(*) AS n FROM automation_fires WHERE rule_id=$1", rule_id)
    if row["n"] >= limit:
        return False
    await execute("INSERT INTO automation_fires (rule_id) VALUES ($1)", rule_id)
    return True


async def _run_steps(rule: dict, ev: dict, event_id, actions: list, start: int = 0, done: list | None = None):
    """Koraci redom od `start`. Korak "wait" pauzira pravilo (nastavak iz deljenog schedulera)."""
    rid = str(rule["id"])
    steps = list(done or [])
    stopped = False
    for i in range(start, len(actions)):
        a = actions[i]
        n = i + 1
        if a.get("type") == "wait":
            mins = int(a.get("minutes") or 1)
            steps.append({"n": n, "type": "wait", "ok": True, "minutes": mins})
            due = datetime.now(timezone.utc) + timedelta(minutes=mins)
            if await _add_pending(rule, ev, event_id, due, kind="step",
                                  progress={"next": i + 1, "steps": steps, "actions": actions}):
                await _set_result(event_id, rid, result="stepwait", dueAt=due.isoformat(), steps=steps)
                return
            steps[-1].update(ok=False, error="already")
            stopped = True
            break
        spec = ACTIONS.get(a.get("type"))
        if not spec:
            res = {"ok": False, "error": "Nepoznata akcija"}
        else:
            try:
                res = await spec["run"](rule, a, ev) or {}
            except Exception as e:
                logger.warning(f"Automatizacija '{rule['name']}': korak {n} ({a.get('type')}) pukao: {e}")
                res = {"ok": False, "error": str(e)[:300]}
        steps.append({"n": n, "type": a.get("type"), **res})
        if not res.get("ok") and a.get("onError") != "continue":
            stopped = True
            break
        if i < len(actions) - 1:
            await _set_result(event_id, rid, result="running", steps=steps)
    ok = not stopped and all(s.get("ok") for s in steps)
    await _set_result(event_id, rid, steps=steps, result="fired" if ok else "error")


async def _set_result(event_id, rule_id: str, **fields):
    """Azurira ishod jednog pravila u redu istorije -- atomski u SQL-u (vise pravila istog
    dogadjaja moze da se zavrsi istovremeno); reason/dueAt/steps iz prethodnog ishoda se brisu."""
    if not event_id:
        return
    await execute(
        """UPDATE automation_events SET results = COALESCE((
             SELECT jsonb_agg(CASE WHEN e->>'ruleId' = $2 THEN (e - 'reason' - 'dueAt' - 'steps') || $3::jsonb
                                   ELSE e END ORDER BY n)
               FROM jsonb_array_elements(results) WITH ORDINALITY AS x(e, n)), '[]'::jsonb)
           WHERE id=$1""", event_id, rule_id, json.loads(json.dumps(fields, default=str)))


async def _fire(rule: dict, ev: dict, event_id, waited_since: datetime | None = None):
    """Izvrsavanje pravila: prvo provera zauzetosti (patching/skripta), pa akcije."""
    rid = str(rule["id"])
    conds = _j(rule["conditions"], {})
    why = await _busy(rule, ev)
    if why:
        start = waited_since or datetime.now(timezone.utc)
        limit = int(conds.get("maxWaitMinutes") or DEFAULT_MAX_WAIT_MIN)
        if datetime.now(timezone.utc) - start < timedelta(minutes=limit):
            due = datetime.now(timezone.utc) + timedelta(seconds=WAIT_RETRY_SEC)
            await _add_pending(rule, ev, event_id, due, kind="wait", waited_since=start)
            await _set_result(event_id, rid, result="waiting", reason=why)
            return
        await _set_result(event_id, rid, result="skipped", reason=why)
        return
    if not await _rate_ok(rid, int(conds.get("maxPerHour") or DEFAULT_MAX_PER_HOUR)):
        await _set_result(event_id, rid, result="skipped", reason="ratelimit")
        return
    await _mark_run(rid, ev["resource_id"])
    await _set_result(event_id, rid, result="running")
    await _run_steps(rule, ev, event_id, actions_of(rule))


# ── cekanja (deljeni scheduler) ──────────────────────────────────────────────
def _job(pid) -> str:
    return f"auto_{pid}"


async def _add_pending(rule: dict, ev: dict, event_id, due: datetime, kind: str,
                       waited_since: datetime | None = None, progress: dict | None = None):
    row = await fetchrow(
        """INSERT INTO automation_pending (rule_id, tenant_id, event_id, kind, event_type, resource_type,
                                          resource_id, resource_name, data, due_at, waited_since, progress)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12::jsonb)
           ON CONFLICT (rule_id, resource_key) DO NOTHING RETURNING id""",
        rule["id"], ev["tenant_id"], event_id, kind, ev["type"], ev["resource_type"], ev["resource_id"],
        ev["resource_name"], json.loads(json.dumps(ev["data"], default=str)), due, waited_since,
        json.loads(json.dumps(progress, default=str)) if progress is not None else None)
    if row:
        _schedule(str(row["id"]), due)
    return row


def _schedule(pid: str, due: datetime):
    from app.services import schedules as core
    core.run_at(_job(pid), due, _fire_pending, [pid])


async def _drop_pending(rows, result: str, reason: str):
    from app.services import schedules as core
    for p in rows:
        core.cancel_job(_job(p["id"]))
        await _set_result(p["event_id"], str(p["rule_id"]), result=result, reason=reason)


async def _cancel_by(ev: dict, ev_def: dict):
    """Dogadjaj (npr. oporavak) ponistava 'traje N min' cekanja koja je on razresio."""
    types = [t for t, d in EVENTS.items() if ev["type"] in d["cancel_by"]]
    if not types or not ev["resource_id"]:
        return
    rows = await fetch(
        """DELETE FROM automation_pending WHERE tenant_id=$1 AND resource_id=$2 AND kind='delay'
             AND event_type = ANY($3::text[]) RETURNING id, rule_id, event_id""",
        ev["tenant_id"], ev["resource_id"], types)
    await _drop_pending(rows, "cancelled", ev["type"])


async def _fire_pending(pid: str):
    """Deljeni scheduler: isteklo 'traje N min' ili sledeci pokusaj posle zauzetosti."""
    try:
        p = await fetchrow("DELETE FROM automation_pending WHERE id=$1 RETURNING *", pid)
        if not p:
            return
        p = dict(p)
        rule = await fetchrow(
            """SELECT r.* FROM automation_rules r LEFT JOIN automation_groups g ON g.id = r.group_id
                WHERE r.id=$1 AND r.enabled AND (g.id IS NULL OR g.enabled)""", p["rule_id"])
        rid = str(p["rule_id"])
        if not rule:
            await _set_result(p["event_id"], rid, result="cancelled", reason="disabled")
            return
        rule = dict(rule)
        ev = {"type": p["event_type"], "tenant_id": str(p["tenant_id"]), "resource_type": p["resource_type"],
              "resource_id": str(p["resource_id"]) if p["resource_id"] else None,
              "resource_name": p["resource_name"], "data": _j(p["data"], {})}
        if p["kind"] == "step":     # AUTO_STEPS_V1: nastavak posle koraka "Sacekaj"
            prog = _j(p["progress"], {})
            await _run_steps(rule, ev, p["event_id"], prog.get("actions") or [], int(prog.get("next") or 0),
                             prog.get("steps") or [])
            return
        ev_def = EVENTS.get(ev["type"])
        if not ev_def:
            return
        if p["kind"] == "delay":
            if not await _state_ok(ev_def, ev["resource_type"], ev["resource_id"]):
                await _set_result(p["event_id"], rid, result="cancelled", reason="state")
                return
            if _window_miss(_j(rule["conditions"], {})):
                await _set_result(p["event_id"], rid, result="window")
                return
        await _fire(rule, ev, p["event_id"], waited_since=p["waited_since"] if p["kind"] == "wait" else None)
    except Exception as e:
        logger.warning(f"Cekanje automatizacije {pid} nije obradjeno: {e}")


async def recover_pending():
    """Posle restarta: cekanja iz baze ponovo u scheduler (istekla -- za nekoliko sekundi).
    Pravila koja su bila usred koraka (ishod "u toku") prekinuta su restartom -- oznacavaju se."""
    try:
        await execute(
            """UPDATE automation_events SET results = (
                 SELECT jsonb_agg(CASE WHEN e->>'result' = 'running'
                                       THEN e || '{"result": "error", "reason": "interrupted"}'::jsonb ELSE e END
                                  ORDER BY n)
                   FROM jsonb_array_elements(results) WITH ORDINALITY AS x(e, n))
               WHERE occurred_at > NOW() - interval '2 days' AND occurred_at < $1
                 AND results @> '[{"result": "running"}]'::jsonb""", STARTED_AT)
    except Exception as e:
        logger.error(f"Automatizacija: oznacavanje prekinutih pravila: {e}")
    try:
        rows = await fetch("SELECT id, due_at FROM automation_pending")
        soon = datetime.now(timezone.utc) + timedelta(seconds=10)
        for r in rows:
            _schedule(str(r["id"]), max(r["due_at"], soon))
        if rows:
            logger.info(f"Automatizacija: {len(rows)} cekanja vraceno u scheduler")
    except Exception as e:
        logger.error(f"Automatizacija recover_pending: {e}")


# ── obrada ────────────────────────────────────────────────────────────────────
async def _process(ev: dict):
    try:
        ev_def = EVENTS[ev["type"]]
        if ev["resource_id"] and not ev["resource_name"] and ev["resource_type"]:
            ev["resource_name"] = (await resource_names(ev["resource_type"], [ev["resource_id"]])).get(ev["resource_id"])
        await _cancel_by(ev, ev_def)
        rules = await fetch(
            """SELECT r.* FROM automation_rules r LEFT JOIN automation_groups g ON g.id = r.group_id
                WHERE r.tenant_id=$1 AND r.event_type=$2 AND r.enabled AND (g.id IS NULL OR g.enabled)
                  AND (cardinality(r.resource_ids) = 0 OR $3::uuid = ANY(r.resource_ids))
                ORDER BY r.name""", ev["tenant_id"], ev["type"], ev["resource_id"])
        results, now_fire, delayed, cancel_rows = [], [], [], []
        for r in rules:
            r = dict(r)
            rid = str(r["id"])
            base = {"ruleId": rid, "ruleName": r["name"]}
            conds = _j(r["conditions"], {})
            miss = _value_miss(ev_def, conds, ev["data"])
            pend = await fetchrow("SELECT id, event_id, rule_id, kind FROM automation_pending WHERE rule_id=$1 AND resource_key=$2",
                                  rid, ev["resource_id"] or "")
            if miss:
                if pend and pend["kind"] == "delay":   # merenje ispod praga ponistava "traje N min"
                    await execute("DELETE FROM automation_pending WHERE id=$1", pend["id"])
                    cancel_rows.append(pend)
                results.append({**base, "result": "condition", "reason": miss})
                continue
            if pend:              # vec ceka (isti dogadjaj traje) -- ne dupliraj
                results.append({**base, "result": "already"})
                continue
            if not await _cooldown_ok(rid, ev["resource_id"], r["cooldown_minutes"]):
                results.append({**base, "result": "cooldown"})
                continue
            for_min = int(conds.get("forMinutes") or 0)
            if for_min > 0 and durable(ev_def):
                due = datetime.now(timezone.utc) + timedelta(minutes=for_min)
                res = {**base, "result": "pending", "dueAt": due.isoformat()}
                results.append(res)
                delayed.append((r, due))
                continue
            if _window_miss(conds):
                results.append({**base, "result": "window"})
                continue
            res = {**base, "result": "running"}
            results.append(res)
            now_fire.append(r)
        if cancel_rows:
            await _drop_pending(cancel_rows, "cancelled", "condition")
        acted = now_fire or delayed
        if not (ev_def["persist"] or acted):
            return
        if not ev_def["persist"]:   # merenja: u istoriji samo pravila koja nesto rade
            results = [x for x in results if x["result"] in ("running", "pending")]
        row = await fetchrow(
            """INSERT INTO automation_events (tenant_id, event_type, resource_type, resource_id,
                                              resource_name, data, results)
               VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb) RETURNING id""",
            ev["tenant_id"], ev["type"], ev["resource_type"], ev["resource_id"], ev["resource_name"],
            json.loads(json.dumps(ev["data"], default=str)), results)
        for r, due in delayed:
            if not await _add_pending(r, ev, row["id"], due, kind="delay"):
                await _set_result(row["id"], str(r["id"]), result="already")
        await asyncio.gather(*(_fire(r, ev, row["id"]) for r in now_fire), return_exceptions=True)
    except Exception as e:
        logger.warning(f"Obrada dogadjaja {ev.get('type')} nije uspela: {e}")


# ── brisanje resursa / objekata na koje pravila pokazuju ─────────────────────
async def _purge_targets(tid: str, rtype: str, rid: str) -> list:
    """AUTO_STEPS_V1: obrisan resurs izlazi iz ciljeva koraka; pravilo ciji korak ostane bez
    cilja brise se (kao pravilo bez resursa)."""
    types = [a["type"] for a in ACTIONS.values() if a["targets"] == rtype]
    if not types:
        return []
    gone = []
    for r in await fetch("SELECT id, name, actions FROM automation_rules WHERE tenant_id=$1 AND actions::text LIKE $2",
                         tid, f"%{rid}%"):
        acts = [norm_action(a) for a in _j(r["actions"], [])]
        changed = drop = False
        for a in acts:
            t = a.get("targets")
            if a.get("type") in types and isinstance(t, list) and rid in t:
                a["targets"] = [x for x in t if x != rid]
                changed = True
                drop = drop or not a["targets"]
        if drop:
            gone += await fetch("DELETE FROM automation_rules WHERE id=$1 RETURNING id, name", r["id"])
        elif changed:
            await execute("UPDATE automation_rules SET actions=$2::jsonb WHERE id=$1", r["id"], acts)
    return gone


async def _purge(action, tid, resource_type, rid, name, rtypes: list, refs: list):
    if not rid:
        return
    from app.services.audit import log_event
    from app.services import schedules as core
    dropped = []
    try:
        for rt in rtypes:
            dropped += await fetch(
                """DELETE FROM automation_rules WHERE tenant_id=$1 AND resource_type=$2
                     AND resource_ids = ARRAY[$3::uuid] RETURNING id, name""", tid, rt, rid)
            await execute("""UPDATE automation_rules SET resource_ids = array_remove(resource_ids, $2::uuid)
                              WHERE tenant_id=$1 AND $2::uuid = ANY(resource_ids)""", tid, rid)
            dropped += await _purge_targets(tid, rt, str(rid))
            await execute("DELETE FROM automation_last_run WHERE server_id=$1", rid)
            for p in await fetch("DELETE FROM automation_pending WHERE resource_id=$1 RETURNING id", rid):
                core.cancel_job(_job(p["id"]))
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
from app.services import automation_actions  # noqa: E402,F401  -- AUTO_STEPS_V1: sacekaj, webhook, mejl

# app/services/patch_schedule.py
# PATCHING_SCHED_V2 (2.12.2026): zakazani patching -- politike sa cron rasporedom.
# Forma i ponasanje kao "Zakazano" za skripte (APScheduler posao po politici, "Pokreni odmah",
# pauza), plus: trajanje, sta radi (samo provera / primeni bezbednosna / primeni sva), restart,
# pauziranje updatera, paralelno, obuhvat (svi serveri tenanta ili jedan server).
# - politika servera potpuno zamenjuje politike tenanta za taj server; server moze biti iskljucen
# - izvrsavanja jednog tenanta idu jedno za drugim, hronoloski; ako je izvrsavanje cekalo dok mu
#   nije isteklo trajanje -- preskace se
# - PRIORITET SKRIPTI (po serveru): dok na serveru radi izvrsavanje skripte -- patching ceka;
#   ako je za server zakazana skripta u narednih 30 min -- primena i restart cekaju da ona prodje
# - nova primena ne pocinje ako do kraja ostaje < 30 min, restart ne posle kraja
# - na serverima sa odobrenjem automatska primena vazi samo ako je politiku sacuvao superadmin
# - propusteno izvrsavanje se ne nadoknadjuje (misfire 10 min); mejl: alarm kad nesto ne uspe / uvek
# SCHED_UNIFIED_V1 (3.12.2026): politike su redovi tabele schedules (category='patch', opcije u params),
# istorija je schedule_runs; registraciju, cron i "jednom" radi services/schedules.py, ovde je izvrsilac.
# PATCH_MULTI_V1 (10.12.2026): politika servera vazi za listu izabranih servera (schedules.server_ids);
# prazna lista = politika tenanta. Server iz bar jedne aktivne politike servera izlazi iz politika tenanta.
import asyncio
import logging
import re
from datetime import datetime, timedelta

import asyncpg
from app.database import fetch, fetchrow, execute
from app.services import patching as svc
from app.services.bgtasks import create_bg_task
from app.services import schedules as core

logger = logging.getLogger(__name__)

ACTIONS = ("check_only", "auto_security", "auto_all")
ACTION_LABEL = {"check_only": "Samo provera", "auto_security": "Primeni bezbednosna", "auto_all": "Primeni sva"}
MISFIRE_SEC = 600             # izvrsavanje se pokrece ako je zakasnilo najvise 10 min
NO_NEW_APPLY_MIN = 30         # nova primena ne pocinje ako do kraja ostaje manje
NO_REBOOT_MIN = 5             # restart ne pocinje ako do kraja ostaje manje
SCRIPT_LOOKAHEAD_MIN = 30     # zakazana skripta u narednih N min ima prednost pred primenom/restartom
SCRIPT_WAIT_POLL_SEC = 30
_running: set[str] = set()
_tenant_locks: dict[str, asyncio.Lock] = {}


def _tz():
    return core.tz()


def now_local() -> datetime:
    return core.now_local()


def _lock(tid: str) -> asyncio.Lock:
    if tid not in _tenant_locks:
        _tenant_locks[tid] = asyncio.Lock()
    return _tenant_locks[tid]


PARAM_DEFAULTS = {"action": "check_only", "duration_min": 180, "auto_reboot": False,
                  "pause_updaters": False, "max_parallel": 2}


def flat(row) -> dict:
    """Red tabele schedules -> recnik sa opcijama patchinga na vrhu (kao ranije patch_schedules)."""
    d = dict(row)
    params = d.get("params") or {}
    if isinstance(params, str):
        import json
        params = json.loads(params)
    for k, v in PARAM_DEFAULTS.items():
        d[k] = params.get(k, v)
    return d


async def fire(row: dict, occ: datetime, manual: bool, user: dict | None = None) -> dict:
    """Izvrsilac za core.schedules: novo izvrsavanje politike (red u schedule_runs) u pozadini."""
    p = flat(row)
    sids = list(p.get("server_ids") or [])
    srv_label = None
    if sids:
        nm = [x["name"] for x in await fetch("SELECT name FROM servers WHERE id = ANY($1::uuid[]) ORDER BY name", sids)]
        srv_label = ", ".join(nm[:3]) + (f" +{len(nm) - 3}" if len(nm) > 3 else "") if nm else None
    r = await fetchrow(
        """INSERT INTO schedule_runs (tenant_id, schedule_id, category, schedule_name, server_name, occurrence, ends_at, manual)
           VALUES ($1, $2, 'patch', $3, $4, $5, $6, $7) ON CONFLICT (schedule_id, occurrence) DO NOTHING RETURNING id""",
        p["tenant_id"], p["id"], p["name"], srv_label, occ,
        occ + timedelta(minutes=int(p["duration_min"])), manual)
    if not r:
        raise ValueError("Politika je upravo pokrenuta -- pokusaj ponovo za minut")
    await execute("UPDATE schedules SET last_run_at=NOW() WHERE id=$1", p["id"])
    srid = str(r["id"])
    create_bg_task(run_schedule(srid, str(p["tenant_id"])))
    return {"runId": srid}


# ── ko je obuhvacen ───────────────────────────────────────────────────────────
async def servers_for(sched: dict) -> list[dict]:
    """Politika servera -> taj server. Politika tenanta -> serveri tenanta koji nemaju
    sopstvenu politiku. Iskljuceni serveri nikad.
    ORDER_PICK_V1: izabrani serveri idu redosledom iz politike (red cekanja uz max_parallel)."""
    if sched.get("server_ids"):
        rows = await fetch(
            """SELECT id, name, patch_require_approval FROM servers
               WHERE id = ANY($1::uuid[]) AND active AND NOT patch_automation_off AND os_type = ANY($2::text[])
               ORDER BY array_position($1::uuid[], id)""",
            list(sched["server_ids"]), list(svc.PATCHABLE_OS))
    else:
        rows = await fetch(
            """SELECT s.id, s.name, s.patch_require_approval FROM servers s
               WHERE s.tenant_id=$1 AND s.active AND NOT s.patch_automation_off AND s.os_type = ANY($2::text[])
                 AND NOT EXISTS (SELECT 1 FROM schedules ps WHERE ps.category = 'patch' AND s.id = ANY(ps.server_ids)
                                 AND ps.active)  -- SCHED_OWN_ACTIVE_V1: pauzirana politika servera ne iskljucuje tenant
               ORDER BY s.name""", sched["tenant_id"], list(svc.PATCHABLE_OS))
    return [dict(r) for r in rows]


def _blocked(sched: dict, srv: dict) -> bool:
    return bool(srv["patch_require_approval"] and sched["action"] != "check_only" and not sched["set_by_superadmin"])


async def effective(tenant_id: str) -> list[dict]:
    """Po serveru: koje politike vaze (tenanta / sopstvene / iskljuceno) i sledece izvrsavanje."""
    scheds = [flat(r) for r in await fetch("SELECT * FROM schedules WHERE tenant_id=$1 AND category='patch'", tenant_id)]
    rows = await fetch(
        """SELECT id, name, patch_automation_off, patch_require_approval FROM servers
           WHERE tenant_id=$1 AND active AND os_type = ANY($2::text[])""", tenant_id, list(svc.PATCHABLE_OS))
    out = []
    for s in rows:
        own = [p for p in scheds if s["id"] in (p["server_ids"] or []) and p["active"]]  # SCHED_OWN_ACTIVE_V1
        scope = "off" if s["patch_automation_off"] else ("own" if own else "tenant")
        mine = [] if scope == "off" else (own if own else [p for p in scheds if not p["server_ids"]])
        items = []
        for p in mine:
            if not p["active"]:
                continue
            n = core.get_next(str(p["id"]))
            if not n:
                try:
                    nn = core.next_runs(p["cron_expression"], p.get("run_once_at"), 1)
                    n = nn[0] if nn else None
                except ValueError:
                    n = None
            items.append({"id": str(p["id"]), "name": p["name"], "action": p["action"],
                          "auto_reboot": p["auto_reboot"], "next": n.isoformat() if n else None,
                          "blocked": _blocked(p, dict(s))})
        items.sort(key=lambda x: x["next"] or "9999")
        out.append({"server_id": str(s["id"]), "server_name": s["name"], "scope": scope,
                    "require_approval": s["patch_require_approval"], "schedules": items,
                    "next": items[0]["next"] if items else None})
    return out


# ── prioritet skripti ─────────────────────────────────────────────────────────
async def _script_running(sid: str) -> str | None:
    r = await fetchrow(
        """SELECT e.script_name FROM execution_results er JOIN executions e ON e.id = er.execution_id
           WHERE er.server_id=$1 AND er.status IN ('pending','running') AND e.status='running'
           ORDER BY e.started_at DESC LIMIT 1""", sid)
    return r["script_name"] if r else None


async def _script_soon(sid: str, minutes: int) -> str | None:
    return await core.scripts_due_soon(sid, minutes)


async def _yield_to_scripts(sid: str, ends: datetime, need_min: float, upcoming: bool) -> str | None:
    """Ceka dok na serveru radi skripta (i, ako je upcoming, dok ne prodje skripta zakazana
    u narednih 30 min). Vraca None kad sme da se nastavi, ili razlog ako je isteklo vreme."""
    while True:
        name = await _script_running(sid)
        if not name and upcoming:
            soon = await _script_soon(sid, SCRIPT_LOOKAHEAD_MIN)
            if soon:
                name = f"{soon} (zakazana uskoro)"
        if not name:
            return None
        if _until_end(ends) < need_min:
            return f"čekala se skripta „{name}“ dok nije isteklo trajanje"
        await asyncio.sleep(SCRIPT_WAIT_POLL_SEC)


# ── izvrsavanje ───────────────────────────────────────────────────────────────
def _until_end(ends_at: datetime) -> float:
    return (ends_at - datetime.now(ends_at.tzinfo)).total_seconds() / 60


async def _new_check(tid: str, sid: str, label: str, srid: str) -> str | None:
    if await fetchrow("""SELECT 1 FROM patch_runs WHERE server_id=$1
                         AND reboot_status IN ('rebooting','pending_approval')""", sid):
        return None
    try:
        row = await fetchrow(
            """INSERT INTO patch_runs (tenant_id, server_id, status, checked_by_name, triggered_by, schedule_run_id)
               VALUES ($1, $2, 'checking', $3, 'schedule', $4) RETURNING id""", tid, sid, label, srid)
    except asyncpg.UniqueViolationError:
        return None
    await execute("""UPDATE patch_runs SET status='cancelled', completed_at=NOW()
                     WHERE server_id=$1 AND id<>$2 AND status IN ('available','pending_approval')""", sid, row["id"])
    rid = str(row["id"])
    await svc._update(rid)
    return rid


def _add(res: dict, text: str):
    res["note"] = (res["note"] + "; " + text) if res.get("note") else text


async def _one_server(sr: dict, sched: dict, srv: dict, label: str) -> dict:
    sid, tid = str(srv["id"]), str(sr["tenant_id"])
    res = {"server": srv["name"], "serverId": sid, "result": "skipped", "note": None, "runId": None}
    ends = sr["ends_at"]
    action = sched["action"]
    blocked = _blocked(sched, srv)
    if _until_end(ends) < 1:
        res["note"] = "isteklo trajanje pre nego što je došao red na server"
        return res
    why = await _yield_to_scripts(sid, ends, 1, upcoming=False)
    if why:
        res["note"] = why
        return res
    rid = await _new_check(tid, sid, label, str(sr["id"]))
    if not rid:
        res["note"] = "na serveru je već trajala provera, ažuriranje ili restart"
        return res
    res["runId"] = rid
    await svc.run_check(rid)
    run = dict(await fetchrow("SELECT * FROM patch_runs WHERE id=$1", rid))
    if run["status"] == "check_failed":
        res.update(result="failed", note=f"provera nije uspela: {run['error'] or ''}"[:300])
        return res
    pkgs = run["packages"] or []
    sec_count = sum(1 for p in pkgs if p.get("security"))
    if run["status"] == "up_to_date":
        res["result"] = "up_to_date"
    elif action == "check_only":
        res.update(result="checked", note=f"{len(pkgs)} ažuriranja" + (f" ({sec_count} bezb.)" if sec_count else ""))
    elif blocked:
        res.update(result="checked", note=f"{len(pkgs)} ažuriranja -- automatsku primenu na ovom serveru mora da sačuva superadmin")
    else:
        selected = None
        if action == "auto_security":
            key = "id" if run["os_family"] == "windows" else "name"
            sec = [p[key] for p in pkgs if p.get("security")]
            if not sec:
                why = "OS ne označava bezbednosna ažuriranja" if run["os_family"] in ("rhel", "alpine") else "nema bezbednosnih"
                res.update(result="checked", note=f"{len(pkgs)} ažuriranja, {why} -- ništa nije primenjeno")
                return res
            selected = sec if len(sec) < len(pkgs) else None
        why = await _yield_to_scripts(sid, ends, NO_NEW_APPLY_MIN, upcoming=True)
        if why or _until_end(ends) < NO_NEW_APPLY_MIN:
            res.update(result="skipped", note=f"{len(pkgs)} ažuriranja -- primena preskočena: "
                                              + (why or "trajanje ističe"))
            return res
        row = await fetchrow(
            """UPDATE patch_runs SET selected=$2, pause_updaters=$3, auto_reboot=false,
                      requested_by_name=$4, requested_at=NOW(), approved_by_name=$4,
                      status='running', started_at=NOW()
               WHERE id=$1 AND status='available' RETURNING id""",
            rid, selected, bool(sched["pause_updaters"]) and run["os_family"] == "debian", label)
        if not row:
            res["note"] = "stanje se promenilo pre primene"
            return res
        await svc._update(rid)
        await svc.run_apply(rid)
        run = dict(await fetchrow("SELECT * FROM patch_runs WHERE id=$1", rid))
        n = len(selected) if selected is not None else len(pkgs)
        if run["status"] != "completed":
            res.update(result="failed", note=(run.get("error") or "ažuriranje nije uspelo")[:300])
            return res
        res.update(result="updated", note=f"{n} paketa")
    # restart: samo kod politika koje primenjuju, u okviru trajanja, posle skripti
    run = dict(await fetchrow("SELECT * FROM patch_runs WHERE id=$1", rid))
    if run.get("reboot_required"):
        if action == "check_only" or not sched["auto_reboot"]:
            _add(res, "treba restart"); res["rebootRequired"] = True
        elif blocked:
            _add(res, "treba restart (čeka superadmina)"); res["rebootRequired"] = True
        else:
            why = await _yield_to_scripts(sid, ends, NO_REBOOT_MIN, upcoming=True)
            if why or _until_end(ends) < NO_REBOOT_MIN:
                _add(res, "treba restart -- " + (why or "trajanje je isteklo")); res["rebootRequired"] = True
                return res
            await execute("""UPDATE patch_runs SET reboot_status='rebooting', reboot_requested_by_name=$2,
                                    reboot_approved_by_name=$2, reboot_started_at=NOW() WHERE id=$1""", rid, label)
            await svc.run_reboot(rid)
            run = dict(await fetchrow("SELECT * FROM patch_runs WHERE id=$1", rid))
            if run.get("reboot_status") == "done":
                _add(res, f"restartovan ({run.get('reboot_downtime_sec')} s)")
                res["rebooted"] = True
                if res["result"] == "up_to_date":
                    res["result"] = "rebooted"
            else:
                _add(res, f"restart nije uspeo: {run.get('reboot_error') or ''}"[:200])
                res["result"] = "failed"
    return res


async def run_schedule(srid: str, tid: str):
    if srid in _running:
        return
    _running.add(srid)
    results: list[dict] = []
    cancelled = False   # GRACEFUL_CANCEL_V1: pri gasenju recover() zatvara izvrsavanje kao prekinuto i salje mejl
    try:
        # izvrsavanja jednog tenanta idu jedno za drugim, redom kojim su zakazana --
        # zakljucavanje je PRVI await, da red ostane hronoloski
        async with _lock(tid):
            sr = dict(await fetchrow("SELECT * FROM schedule_runs WHERE id=$1", srid))
            sched = await fetchrow("SELECT * FROM schedules WHERE id=$1", sr["schedule_id"]) if sr["schedule_id"] else None
            if not sched:
                await execute("UPDATE schedule_runs SET status='skipped', finished_at=NOW() WHERE id=$1", srid)
                return
            sched = flat(sched)
            if _until_end(sr["ends_at"]) < 1:
                await execute("""UPDATE schedule_runs SET status='skipped', finished_at=NOW(),
                                   summary=$2 WHERE id=$1""", srid,
                              [{"server": "—", "result": "skipped",
                                "note": "čekalo je prethodno izvršavanje dok nije isteklo trajanje"}])
                return
            await execute("UPDATE schedule_runs SET status='running', started_at=NOW() WHERE id=$1", srid)
            label = f"zakazano: {sched['name']}"
            servers = await servers_for(sched)
            logger.info(f"Patch politika '{sched['name']}' ({srid}): {len(servers)} servera, paralelno {sched['max_parallel']}")
            sem = asyncio.Semaphore(sched["max_parallel"])

            async def one(srv):
                async with sem:
                    try:
                        r = await _one_server(sr, sched, srv, label)
                    except Exception as e:
                        logger.exception(f"patch politika {srid}, server {srv['name']}")
                        r = {"server": srv["name"], "serverId": str(srv["id"]), "result": "failed", "note": str(e)[:300]}
                    results.append(r)
                    await execute("UPDATE schedule_runs SET summary=$2 WHERE id=$1", srid, results)

            await asyncio.gather(*(one(s) for s in servers))
            await execute("UPDATE schedule_runs SET status='done', finished_at=NOW(), summary=$2 WHERE id=$1",
                          srid, results)
    except asyncio.CancelledError:
        cancelled = True
        raise
    except Exception as e:
        logger.exception(f"patch politika {srid}")
        await execute("UPDATE schedule_runs SET status='done', finished_at=NOW(), summary=$2 WHERE id=$1",
                      srid, results + [{"server": "—", "result": "failed", "note": f"greška: {e}"[:300]}])
    finally:
        _running.discard(srid)
        if cancelled:
            raise asyncio.CancelledError()
        try:
            await send_summary(srid)
        except Exception as e:
            logger.warning(f"patch politika {srid}: mejl nije poslat: {e}")


# ── mejl (kao kod zakazanih skripti: alarm kad nesto ne uspe / uvek izvestaj) ──
RESULT_LABEL = {"updated": ("Ažurirano", "#22c55e"), "rebooted": ("Restartovan", "#22c55e"),
                "up_to_date": ("Ažurno", "#22c55e"), "checked": ("Provereno", "#eab308"),
                "failed": ("Greška", "#ef4444"), "skipped": ("Preskočeno", "#9ca3af")}
RESULT_LABEL_EN = {"updated": "Updated", "rebooted": "Restarted", "up_to_date": "Up to date",
                   "checked": "Checked", "failed": "Error", "skipped": "Skipped"}   # I18N_V1
# I18N_V1: tekstovi mejla sa sazetkom (sr, en)
_SUM = {
    "updated": ("{n} ažurirano", "{n} updated"), "checked": ("{n} ima ažuriranja", "{n} with updates"),
    "failed": ("{n} greška", "{n} failed"), "skipped": ("{n} preskočeno", "{n} skipped"),
    "reboot": ("{n} treba restart", "{n} need a restart"), "none": ("sve ažurno", "all up to date"),
    "interrupted": (" (prekinuto)", " (interrupted)"), "skipped_run": (" (preskočeno)", " (skipped)"),
    "manual": (" · ručno pokrenuto", " · started manually"), "result": ("Rezultat", "Result"), "details": ("Detalji", "Details"),
    "footer": ("Server Manager — zakazani patching. Detalji i izlaz: Patching → Izvršavanja.",
               "Server Manager — scheduled patching. Details and output: Patching → Runs."),
}


async def send_summary(srid: str):
    from app.services.notify import send_email, get_recipients_by_lang
    from app.services.i18n import translate_text
    sr = await fetchrow(
        """SELECT sr.*, t.name AS tenant_name, t.alerts_enabled, ps.notify_on_failure, ps.notify_always
           FROM schedule_runs sr JOIN tenants t ON t.id = sr.tenant_id
           LEFT JOIN schedules ps ON ps.id = sr.schedule_id WHERE sr.id=$1""", srid)
    if not sr or sr["emailed"] or not sr["alerts_enabled"]:
        return
    res = sr["summary"] or []
    problem = sr["status"] in ("interrupted", "skipped") or any(
        r.get("result") in ("failed", "skipped") for r in res)
    if not (sr["notify_always"] or (sr["notify_on_failure"] and problem)):
        return
    by_lang = await get_recipients_by_lang(str(sr["tenant_id"]))
    if not by_lang or not res:
        await execute("UPDATE schedule_runs SET emailed=true WHERE id=$1", srid)
        return
    cnt = {k: sum(1 for r in res if r.get("result") == k) for k in RESULT_LABEL}
    reboot_left = sum(1 for r in res if r.get("rebootRequired"))
    start = (sr["started_at"] or sr["occurrence"]).astimezone(_tz()).strftime("%d.%m.%Y %H:%M")
    end = (sr["finished_at"] or datetime.now(_tz())).astimezone(_tz()).strftime("%H:%M")
    order = ["failed", "skipped", "updated", "rebooted", "checked", "up_to_date"]
    sent = False
    for lang, recipients in by_lang.items():   # I18N_V1: mejl po jeziku primalaca
        T = lambda k, **kw: _SUM[k][1 if lang == "en" else 0].format(**kw)
        parts = []
        if cnt["updated"] + cnt["rebooted"]: parts.append(T("updated", n=cnt["updated"] + cnt["rebooted"]))
        if cnt["checked"]: parts.append(T("checked", n=cnt["checked"]))
        if cnt["failed"]: parts.append(T("failed", n=cnt["failed"]))
        if cnt["skipped"]: parts.append(T("skipped", n=cnt["skipped"]))
        if reboot_left: parts.append(T("reboot", n=reboot_left))
        if not parts: parts.append(T("none"))
        subject = (f"[Server Manager] [{sr['tenant_name']}] Patching: {sr['schedule_name']} — " + " · ".join(parts)
                   + {"interrupted": T("interrupted"), "skipped": T("skipped_run")}.get(sr["status"], ""))
        rows = ""
        for r in sorted(res, key=lambda r: (order.index(r["result"]) if r.get("result") in order else 9, r.get("server", ""))):
            lbl, col = RESULT_LABEL.get(r.get("result"), (r.get("result"), "#9ca3af"))
            if lang == "en":
                lbl = RESULT_LABEL_EN.get(r.get("result"), lbl)
            note = translate_text(r.get("note") or "", lang)
            rows += (f'<tr><td style="padding:4px 8px;border-bottom:1px solid #eee;">{r.get("server")}</td>'
                     f'<td style="padding:4px 8px;border-bottom:1px solid #eee;color:{col};font-weight:600;">{lbl}</td>'
                     f'<td style="padding:4px 8px;border-bottom:1px solid #eee;color:#555;">{note}</td></tr>')
        body = f"""
    <div style="font-family:-apple-system,sans-serif;max-width:640px;">
      <h2 style="color:#374151;">Patching — {sr['schedule_name']}{(' (' + sr['server_name'] + ')') if sr['server_name'] else ''}</h2>
      <p style="font-size:14px;color:#555;">{start} – {end}{T("manual") if sr['manual'] else ''}</p>
      <table style="border-collapse:collapse;font-size:13px;width:100%;">
        <tr style="text-align:left;color:#888;"><th style="padding:4px 8px;">Server</th><th style="padding:4px 8px;">{T("result")}</th><th style="padding:4px 8px;">{T("details")}</th></tr>
        {rows}
      </table>
      <p style="color:#888;font-size:12px;margin-top:20px;">{T("footer")}</p>
    </div>"""
        sent = await send_email(recipients, subject, body) or sent
    if sent:
        await execute("UPDATE schedule_runs SET emailed=true WHERE id=$1", srid)


async def recover():
    """Izvrsavanja koja su trajala/cekala kad je aplikacija restartovana: pojedinacna
    azuriranja i restarti nastavljaju sami (patching.recover); izvrsavanje politike se
    zatvara kao prekinuto (ili preskoceno ako nije ni pocelo) i salje se mejl."""
    try:
        for r in await fetch("""SELECT id, status FROM schedule_runs
                                WHERE category='patch' AND status IN ('running','queued')"""):
            srid = str(r["id"])
            if r["status"] == "queued":
                await execute("""UPDATE schedule_runs SET status='skipped', finished_at=NOW(), summary=$2
                                 WHERE id=$1""", srid,
                              [{"server": "—", "result": "skipped", "note": "aplikacija je restartovana pre početka"}])
            else:
                runs = await fetch(
                    """SELECT pr.id, pr.status, s.name FROM patch_runs pr
                       JOIN servers s ON s.id = pr.server_id WHERE pr.schedule_run_id=$1""", srid)
                summary = [{"server": x["name"], "runId": str(x["id"]),
                            "result": {"completed": "updated", "up_to_date": "up_to_date", "available": "checked",
                                       "failed": "failed", "check_failed": "failed"}.get(x["status"], "skipped"),
                            "note": "prekinuto restartom aplikacije" + (
                                " (ažuriranje nastavlja na serveru)" if x["status"] == "running" else "")}
                           for x in runs]
                await execute("""UPDATE schedule_runs SET status='interrupted', finished_at=NOW(), summary=$2
                                 WHERE id=$1""", srid, summary)
            create_bg_task(send_summary(srid))
    except Exception as e:
        logger.error(f"patch schedule recover: {e}")

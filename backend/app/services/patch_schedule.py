# app/services/patch_schedule.py
# PATCHING_SCHED_V1 (2.12.2026): zakazani patching.
# - prozori odrzavanja (nedeljno / N-ti dan u mesecu), vreme u lokalnoj zoni servera aplikacije
# - politika po tenantu, server je moze pregaziti (NULL = nasledjuje)
# - u prozoru: provera -> primena po politici -> restart (ako je ukljucen i ima vremena u prozoru)
# - najvise max_parallel servera istovremeno; nova primena ne pocinje ako do kraja prozora ostaje < 30 min
# - na serverima sa odobrenjem automatika vazi samo ako je politiku postavio superadmin
# - propusten prozor se ne nadoknadjuje; dnevna provera (bez primene) po tenantu
# - zbirni mejl posle svakog prozora (primaoci alarma tenanta, glavni prekidac alerts_enabled)
import asyncio
import logging
from datetime import datetime, timedelta, date, time as dtime

import asyncpg

from app.database import fetch, fetchrow, execute
from app.services import patching as svc
from app.services.bgtasks import create_bg_task

logger = logging.getLogger(__name__)

MODES = ("off", "check_only", "auto_security", "auto_all")
MODE_LABEL = {"off": "Isključeno", "check_only": "Samo provera",
              "auto_security": "Automatski: bezbednosna", "auto_all": "Automatski: sva"}
START_GRACE_MIN = 10          # prozor se pokrece ako je tick zakasnio najvise ovoliko
NO_NEW_APPLY_MIN = 30         # nova primena ne pocinje ako do kraja prozora ostaje manje
NO_REBOOT_MIN = 5             # restart ne pocinje ako do kraja prozora ostaje manje
DAILY_GRACE_MIN = 60
_running_windows: set[str] = set()


def _tz():
    from app.services.monitor import scheduler
    return scheduler.timezone


def now_local() -> datetime:
    return datetime.now(_tz())


# ── termini prozora ───────────────────────────────────────────────────────────
def _matches(w: dict, d: date) -> bool:
    wd = d.isoweekday()
    if w["recurrence"] == "weekly":
        return wd in (w["weekdays"] or [])
    if w.get("month_weekday") != wd or not w.get("month_week"):
        return False
    if w["month_week"] == 5:   # poslednji takav dan u mesecu
        return (d + timedelta(days=7)).month != d.month
    return (d.day - 1) // 7 + 1 == w["month_week"]


def _occ(w: dict, d: date) -> datetime:
    st = w["start_time"] if isinstance(w["start_time"], dtime) else dtime.fromisoformat(str(w["start_time"]))
    return datetime.combine(d, st).replace(tzinfo=_tz())


def next_occurrence(w: dict, after: datetime | None = None) -> datetime | None:
    after = after or now_local()
    d = after.date()
    for i in range(0, 400):
        day = d + timedelta(days=i)
        if _matches(w, day):
            o = _occ(w, day)
            if o > after:
                return o
    return None


def describe(w: dict) -> str:
    names = ["", "pon", "uto", "sre", "čet", "pet", "sub", "ned"]
    t = str(w["start_time"])[:5]
    if w["recurrence"] == "weekly":
        days = ", ".join(names[d] for d in sorted(w["weekdays"] or []))
        rec = f"svake nedelje: {days}"
    else:
        full = ["", "ponedeljak", "utorak", "sreda", "četvrtak", "petak", "subota", "nedelja"]
        wd = w.get("month_weekday") or 0
        fem = wd in (3, 6, 7)   # sreda, subota, nedelja
        nth = {1: ("prvi", "prva"), 2: ("drugi", "druga"), 3: ("treći", "treća"), 4: ("četvrti", "četvrta"),
               5: ("poslednji", "poslednja")}.get(w.get("month_week"), ("?", "?"))[1 if fem else 0]
        rec = f"{nth} {full[wd] if wd else '?'} u mesecu"
    h, m = divmod(w["duration_min"], 60)
    dur = f"{h} h" + (f" {m} min" if m else "") if h else f"{m} min"
    return f"{rec} u {t}, traje {dur}"


# ── efektivna politika ────────────────────────────────────────────────────────
async def effective_policies(tenant_id: str) -> list[dict]:
    """Za svaki server tenanta koji moze da se patchuje: efektivna politika i odakle dolazi."""
    pol = await fetchrow("SELECT * FROM patch_policies WHERE tenant_id=$1", tenant_id)
    pol = dict(pol) if pol else {"mode": "off", "window_id": None, "auto_reboot": False,
                                 "pause_updaters": False, "set_by_superadmin": False}
    default_w = await fetchrow("SELECT id FROM patch_windows WHERE tenant_id=$1 AND is_default AND active", tenant_id)
    windows = {str(r["id"]): dict(r) for r in await fetch(
        "SELECT * FROM patch_windows WHERE tenant_id=$1 AND active", tenant_id)}
    rows = await fetch(
        """SELECT id, name, os_type, patch_require_approval, patch_mode, patch_window_id,
                  patch_auto_reboot, patch_pause_updaters, patch_policy_by_superadmin
           FROM servers WHERE tenant_id=$1 AND active=true AND os_type = ANY($2::text[])""",
        tenant_id, list(svc.PATCHABLE_OS))
    out = []
    for s in rows:
        mode_own = s["patch_mode"] is not None
        mode = s["patch_mode"] if mode_own else pol["mode"]
        by_sa = s["patch_policy_by_superadmin"] if mode_own else pol["set_by_superadmin"]
        wid = s["patch_window_id"] or pol.get("window_id") or (default_w["id"] if default_w else None)
        wid = str(wid) if wid else None
        w = windows.get(wid) if wid else None
        blocked = bool(s["patch_require_approval"] and mode in ("auto_security", "auto_all") and not by_sa)
        out.append({
            "server_id": str(s["id"]), "server_name": s["name"], "os_type": s["os_type"],
            "mode": mode, "mode_inherited": not mode_own,
            "window_id": wid if w else None, "window_name": w["name"] if w else None,
            "window_inherited": s["patch_window_id"] is None,
            "next_window": next_occurrence(w).isoformat() if w and mode != "off" else None,
            "auto_reboot": s["patch_auto_reboot"] if s["patch_auto_reboot"] is not None else pol["auto_reboot"],
            "auto_reboot_inherited": s["patch_auto_reboot"] is None,
            "pause_updaters": s["patch_pause_updaters"] if s["patch_pause_updaters"] is not None else pol["pause_updaters"],
            "pause_updaters_inherited": s["patch_pause_updaters"] is None,
            "require_approval": s["patch_require_approval"],
            "approval_blocked": blocked,
        })
    return out


# ── izvrsavanje prozora ───────────────────────────────────────────────────────
def _until_end(ends_at: datetime) -> float:
    return (ends_at - datetime.now(ends_at.tzinfo)).total_seconds() / 60


async def _new_check(tid: str, sid: str, label: str, triggered_by: str, wrid: str | None) -> str | None:
    if await fetchrow("""SELECT 1 FROM patch_runs WHERE server_id=$1
                         AND (reboot_status IN ('rebooting','pending_approval'))""", sid):
        return None
    try:
        row = await fetchrow(
            """INSERT INTO patch_runs (tenant_id, server_id, status, checked_by_name, triggered_by, window_run_id)
               VALUES ($1, $2, 'checking', $3, $4, $5) RETURNING id""", tid, sid, label, triggered_by, wrid)
    except asyncpg.UniqueViolationError:
        return None
    await execute("""UPDATE patch_runs SET status='cancelled', completed_at=NOW()
                     WHERE server_id=$1 AND id<>$2 AND status IN ('available','pending_approval')""", sid, row["id"])
    rid = str(row["id"])
    await svc._update(rid)
    return rid


async def _server_in_window(wr: dict, pol: dict, label: str) -> dict:
    sid, tid = pol["server_id"], str(wr["tenant_id"])
    res = {"server": pol["server_name"], "serverId": sid, "result": "skipped", "note": None, "runId": None}
    ends = wr["ends_at"]
    if _until_end(ends) < NO_NEW_APPLY_MIN:
        res["note"] = "prozor se zatvarao pre nego što je došao red na server"
        return res
    rid = await _new_check(tid, sid, label, "schedule", str(wr["id"]))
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
    mode = pol["mode"]
    do_reboot = pol["auto_reboot"] and mode in ("auto_security", "auto_all")   # "samo provera" ne menja nista
    if run["status"] == "up_to_date":
        res.update(result="up_to_date", note=None)
    elif mode == "check_only":
        res.update(result="checked", note=f"{len(pkgs)} ažuriranja (samo provera)")
        return res
    elif pol["approval_blocked"]:
        res.update(result="checked", note=f"{len(pkgs)} ažuriranja -- automatiku na ovom serveru mora da uključi superadmin")
        return res
    else:
        selected = None
        if mode == "auto_security":
            key = "id" if run["os_family"] == "windows" else "name"
            sec = [p[key] for p in pkgs if p.get("security")]
            if not sec:
                why = "OS ne označava bezbednosna ažuriranja" if run["os_family"] in ("rhel", "alpine") else "nema bezbednosnih"
                res.update(result="checked", note=f"{len(pkgs)} ažuriranja, {why} -- ništa nije primenjeno")
                return res
            selected = sec if len(sec) < len(pkgs) else None
        if _until_end(ends) < NO_NEW_APPLY_MIN:
            res.update(result="checked", note=f"{len(pkgs)} ažuriranja -- prozor se zatvara, primena preskočena")
            return res
        row = await fetchrow(
            """UPDATE patch_runs SET selected=$2, pause_updaters=$3, auto_reboot=false,
                      requested_by_name=$4, requested_at=NOW(), approved_by_name=$4,
                      status='running', started_at=NOW()
               WHERE id=$1 AND status='available' RETURNING id""",
            rid, selected, bool(pol["pause_updaters"]) and run["os_family"] == "debian", label)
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
    # restart: posle uspesne primene ili kad provera kaze da vec treba
    run = dict(await fetchrow("SELECT * FROM patch_runs WHERE id=$1", rid))
    if run.get("reboot_required"):
        if not do_reboot:
            res["note"] = ((res["note"] + "; ") if res["note"] else "") + "treba restart"
            res["rebootRequired"] = True
        elif pol["approval_blocked"]:
            res["note"] = ((res["note"] + "; ") if res["note"] else "") + "treba restart (čeka superadmina)"
            res["rebootRequired"] = True
        elif _until_end(ends) < NO_REBOOT_MIN:
            res["note"] = ((res["note"] + "; ") if res["note"] else "") + "treba restart -- prozor se zatvorio"
            res["rebootRequired"] = True
        else:
            await execute("""UPDATE patch_runs SET reboot_status='rebooting', reboot_requested_by_name=$2,
                                    reboot_approved_by_name=$2, reboot_started_at=NOW() WHERE id=$1""", rid, label)
            await svc.run_reboot(rid)
            run = dict(await fetchrow("SELECT * FROM patch_runs WHERE id=$1", rid))
            if run.get("reboot_status") == "done":
                res["note"] = ((res["note"] + "; ") if res["note"] else "") + f"restartovan ({run.get('reboot_downtime_sec')} s)"
                res["rebooted"] = True
                if res["result"] == "up_to_date":
                    res["result"] = "rebooted"
            else:
                res["note"] = ((res["note"] + "; ") if res["note"] else "") + f"restart nije uspeo: {run.get('reboot_error') or ''}"[:200]
                res["result"] = "failed"
    return res


async def run_window(wrid: str):
    if wrid in _running_windows:
        return
    _running_windows.add(wrid)
    wr = dict(await fetchrow("SELECT * FROM patch_window_runs WHERE id=$1", wrid))
    results = []
    try:
        w = await fetchrow("SELECT * FROM patch_windows WHERE id=$1", wr["window_id"])
        if not w:
            return
        label = f"zakazano: {wr['window_name']}"
        pols = [p for p in await effective_policies(str(wr["tenant_id"]))
                if p["window_id"] == str(wr["window_id"]) and p["mode"] != "off"]
        logger.info(f"Patch prozor '{wr['window_name']}' ({wrid}): {len(pols)} servera, paralelno {w['max_parallel']}")
        sem = asyncio.Semaphore(w["max_parallel"])

        async def one(p):
            async with sem:
                try:
                    r = await _server_in_window(wr, p, label)
                except Exception as e:
                    logger.exception(f"patch prozor {wrid}, server {p['server_name']}")
                    r = {"server": p["server_name"], "serverId": p["server_id"], "result": "failed", "note": str(e)[:300]}
                results.append(r)
                await execute("UPDATE patch_window_runs SET summary=$2 WHERE id=$1", wrid, results)

        await asyncio.gather(*(one(p) for p in pols))
        await execute("UPDATE patch_window_runs SET status='done', finished_at=NOW(), summary=$2 WHERE id=$1",
                      wrid, results)
    except Exception as e:
        logger.exception(f"patch prozor {wrid}")
        await execute("UPDATE patch_window_runs SET status='done', finished_at=NOW(), summary=$2 WHERE id=$1",
                      wrid, results + [{"server": "—", "result": "failed", "note": f"greška prozora: {e}"[:300]}])
    finally:
        _running_windows.discard(wrid)
        try:
            await send_window_summary(wrid)
        except Exception as e:
            logger.warning(f"patch prozor {wrid}: mejl nije poslat: {e}")


# ── zbirni mejl ───────────────────────────────────────────────────────────────
RESULT_LABEL = {"updated": ("Ažurirano", "#22c55e"), "rebooted": ("Restartovan", "#22c55e"),
                "up_to_date": ("Ažurno", "#22c55e"), "checked": ("Provereno", "#eab308"),
                "failed": ("Greška", "#ef4444"), "skipped": ("Preskočeno", "#9ca3af")}


async def send_window_summary(wrid: str):
    from app.services.notify import send_email, get_recipients
    wr = await fetchrow(
        """SELECT wr.*, t.name AS tenant_name, t.alerts_enabled FROM patch_window_runs wr
           JOIN tenants t ON t.id = wr.tenant_id WHERE wr.id=$1""", wrid)
    if not wr or wr["emailed"] or not wr["alerts_enabled"]:
        return
    res = wr["summary"] or []
    recipients = await get_recipients(str(wr["tenant_id"]))
    if not recipients or not res:
        await execute("UPDATE patch_window_runs SET emailed=true WHERE id=$1", wrid)
        return
    cnt = {k: sum(1 for r in res if r.get("result") == k) for k in RESULT_LABEL}
    reboot_left = sum(1 for r in res if r.get("rebootRequired"))
    parts = []
    if cnt["updated"] + cnt["rebooted"]: parts.append(f"{cnt['updated'] + cnt['rebooted']} ažurirano")
    if cnt["failed"]: parts.append(f"{cnt['failed']} greška")
    if reboot_left: parts.append(f"{reboot_left} treba restart")
    if not parts: parts.append("bez promena")
    interrupted = wr["status"] == "interrupted"
    subject = (f"[Server Manager] [{wr['tenant_name']}] Patching: {wr['window_name']} — "
               + (" · ".join(parts)) + (" (prekinuto)" if interrupted else ""))
    order = ["failed", "updated", "rebooted", "checked", "up_to_date", "skipped"]
    rows = ""
    for r in sorted(res, key=lambda r: (order.index(r.get("result", "skipped")) if r.get("result") in order else 9, r.get("server", ""))):
        lbl, col = RESULT_LABEL.get(r.get("result"), (r.get("result"), "#9ca3af"))
        rows += (f'<tr><td style="padding:4px 8px;border-bottom:1px solid #eee;">{r.get("server")}</td>'
                 f'<td style="padding:4px 8px;border-bottom:1px solid #eee;color:{col};font-weight:600;">{lbl}</td>'
                 f'<td style="padding:4px 8px;border-bottom:1px solid #eee;color:#555;">{r.get("note") or ""}</td></tr>')
    start = wr["started_at"].astimezone(_tz()).strftime("%d.%m.%Y %H:%M")
    end = (wr["finished_at"] or datetime.now(_tz())).astimezone(_tz()).strftime("%H:%M")
    body = f"""
    <div style="font-family:-apple-system,sans-serif;max-width:640px;">
      <h2 style="color:#374151;">Patching — {wr['window_name']}</h2>
      <p style="font-size:14px;color:#555;">{start} – {end}{' · <b style="color:#ef4444">prozor je prekinut restartom aplikacije</b>' if interrupted else ''}</p>
      <table style="border-collapse:collapse;font-size:13px;width:100%;">
        <tr style="text-align:left;color:#888;"><th style="padding:4px 8px;">Server</th><th style="padding:4px 8px;">Rezultat</th><th style="padding:4px 8px;">Detalji</th></tr>
        {rows}
      </table>
      <p style="color:#888;font-size:12px;margin-top:20px;">Server Manager — zakazani patching. Detalji i izlaz: Patching → Izvršavanja prozora.</p>
    </div>"""
    if await send_email(recipients, subject, body):
        await execute("UPDATE patch_window_runs SET emailed=true WHERE id=$1", wrid)


# ── tick (svakog minuta) ──────────────────────────────────────────────────────
async def _daily_checks(now: datetime):
    for p in await fetch("SELECT * FROM patch_policies WHERE daily_check"):
        at = datetime.combine(now.date(), p["daily_check_time"]).replace(tzinfo=_tz())
        if not (at <= now < at + timedelta(minutes=DAILY_GRACE_MIN)):
            continue
        row = await fetchrow("""UPDATE patch_policies SET last_daily_check=$2
                                WHERE tenant_id=$1 AND last_daily_check IS DISTINCT FROM $2 RETURNING tenant_id""",
                             p["tenant_id"], now.date())
        if row:
            create_bg_task(_daily_check_tenant(str(p["tenant_id"])))


async def _daily_check_tenant(tid: str):
    pols = [p for p in await effective_policies(tid) if p["mode"] != "off"]
    sem = asyncio.Semaphore(5)

    async def one(p):
        async with sem:
            last = await fetchrow("SELECT status FROM patch_runs WHERE server_id=$1 ORDER BY created_at DESC LIMIT 1",
                                  p["server_id"])
            if last and last["status"] in ("pending_approval", "checking", "running"):
                return   # ne gazi zahtev koji ceka odobrenje i ne dira ono sto traje
            rid = await _new_check(tid, p["server_id"], "dnevna provera", "daily_check", None)
            if rid:
                await svc.run_check(rid)

    await asyncio.gather(*(one(p) for p in pols), return_exceptions=True)


async def tick():
    try:
        now = now_local()
        for w in await fetch("SELECT * FROM patch_windows WHERE active"):
            w = dict(w)
            for d in (now.date(), now.date() - timedelta(days=1)):
                if not _matches(w, d):
                    continue
                occ = _occ(w, d)
                if occ <= now < occ + timedelta(minutes=START_GRACE_MIN):
                    row = await fetchrow(
                        """INSERT INTO patch_window_runs (tenant_id, window_id, window_name, occurrence, ends_at)
                           VALUES ($1, $2, $3, $4, $5) ON CONFLICT (window_id, occurrence) DO NOTHING RETURNING id""",
                        w["tenant_id"], w["id"], w["name"], occ, occ + timedelta(minutes=w["duration_min"]))
                    if row:
                        create_bg_task(run_window(str(row["id"])))
        await _daily_checks(now)
    except Exception as e:
        logger.error(f"patch tick: {e}")


def start():
    from app.services.monitor import scheduler
    scheduler.add_job(tick, "cron", second=5, id="patch_schedule_tick", replace_existing=True,
                      misfire_grace_time=50, coalesce=True, max_instances=1)
    logger.info("Zakazani patching: tick svakog minuta")


async def recover():
    """Prozor koji je trajao kad je aplikacija restartovana: pojedinacna azuriranja/restarti
    nastavljaju sami (patching.recover), a prozor se zatvara kao prekinut i salje se mejl."""
    try:
        for r in await fetch("SELECT id FROM patch_window_runs WHERE status='running'"):
            wrid = str(r["id"])
            runs = await fetch(
                """SELECT pr.id, pr.status, pr.reboot_status, s.name FROM patch_runs pr
                   JOIN servers s ON s.id = pr.server_id WHERE pr.window_run_id=$1""", wrid)
            summary = [{"server": x["name"], "runId": str(x["id"]),
                        "result": {"completed": "updated", "up_to_date": "up_to_date", "available": "checked",
                                   "failed": "failed", "check_failed": "failed"}.get(x["status"], "skipped"),
                        "note": "prozor prekinut restartom aplikacije" + (
                            " (ažuriranje nastavlja na serveru)" if x["status"] == "running" else "")}
                       for x in runs]
            await execute("UPDATE patch_window_runs SET status='interrupted', finished_at=NOW(), summary=$2 WHERE id=$1",
                          wrid, summary)
            create_bg_task(send_window_summary(wrid))
    except Exception as e:
        logger.error(f"patch schedule recover: {e}")

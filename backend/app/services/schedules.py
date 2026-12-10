# app/services/schedules.py
# SCHED_UNIFIED_V1 (3.12.2026): objedinjeno zakazivanje -- jezgro.
#
# Jedna tabela rasporeda (schedules) za sve kategorije + zajednicka istorija (schedule_runs).
# Ovaj modul: jedan cron parser, registracija u deljeni APScheduler, "jednom" (run_once_at),
# racunanje termina, oporavak posle restarta. Svaka kategorija ima svog izvrsioca:
#   script -> services/scheduler.py      (izvrsavanje skripte, kao ranije "Zakazano")
#   patch  -> services/patch_schedule.py (patching politike)
#
# VAZNO -- dan u nedelji: cron broji 0/7 = nedelja, 1 = ponedeljak ... 6 = subota, a APScheduler 3
# broji 0 = ponedeljak. Ranije se cron prosledjivao direktno (from_crontab), pa su rasporedi sa
# brojem dana radili DAN KASNIJE ("ponedeljak" -> utorak). Ovde se brojevi prevode u imena dana.
import logging
import re
from datetime import datetime, timedelta

from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.date import DateTrigger
from apscheduler.jobstores.base import JobLookupError

from app.database import fetch, fetchrow, execute

logger = logging.getLogger(__name__)

CATEGORIES = ("script", "patch")
MISFIRE_SEC = {"script": 300, "patch": 600}
_DOW_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"]
_NTH = re.compile(r"^(1st|2nd|3rd|4th|5th|last)-(mon|tue|wed|thu|fri|sat|sun)$", re.I)


def _scheduler():
    from app.services.monitor import scheduler
    return scheduler


def tz():
    return _scheduler().timezone


def now_local() -> datetime:
    return datetime.now(tz())


# ── cron ─────────────────────────────────────────────────────────────────────
def _dow_to_aps(field: str) -> str:
    """Cron polje dana u nedelji (0/7=ned) -> APScheduler (imena dana)."""
    f = field.strip().lower()
    if f in ("*", "?"):
        return "*"
    days: set[int] = set()
    for part in f.split(","):
        step = 1
        has_step = "/" in part
        if has_step:
            part, st = part.split("/", 1)
            step = int(st)
            if step < 1:
                raise ValueError("korak mora biti >= 1")
        if part in ("*", ""):
            lo, hi = 0, 6
        elif "-" in part:
            a, b = part.split("-", 1)
            lo, hi = _dow_num(a), _dow_num(b)
            if hi < lo:          # preko kraja nedelje, npr. fri-sun / 5-0
                hi += 7
        else:
            lo = hi = _dow_num(part)
            if has_step:
                hi = 6
        for d in range(lo, hi + 1, step):
            days.add(d % 7)
    if not days:
        raise ValueError("prazno polje dana u nedelji")
    return ",".join(_DOW_NAMES[d] for d in sorted(days))


def _dow_num(tok: str) -> int:
    tok = tok.strip().lower()
    if tok[:3] in _DOW_NAMES:
        return _DOW_NAMES.index(tok[:3])
    n = int(tok)
    if not 0 <= n <= 7:
        raise ValueError(f"dan u nedelji {n}")
    return n


def normalize_cron(expr: str) -> str:
    return " ".join((expr or "").split())


def make_trigger(expr: str) -> CronTrigger:
    """Standardnih 5 polja; dan u mesecu moze i "2nd-wed" / "last-sat" (N-ti dan u mesecu)."""
    parts = normalize_cron(expr).split(" ")
    if len(parts) != 5 or not parts[0]:
        raise ValueError("Cron izraz mora imati 5 polja: minut sat dan-u-mesecu mesec dan-u-nedelji")
    minute, hour, day, month, dow = parts
    try:
        m = _NTH.match(day)
        if m:
            day = f"{m.group(1).lower()} {m.group(2).lower()}"
        return CronTrigger(minute=minute, hour=hour, day=day, month=month,
                           day_of_week=_dow_to_aps(dow), timezone=tz())
    except ValueError as e:
        raise ValueError(f"Neispravan cron izraz: {e}")


def next_runs(expr: str | None, run_once_at: datetime | None = None, count: int = 3,
              after: datetime | None = None) -> list[datetime]:
    after = after or now_local()
    if run_once_at:
        return [run_once_at] if run_once_at > after else []
    trig = make_trigger(expr)
    out, prev = [], None
    t = after
    while len(out) < count:
        n = trig.get_next_fire_time(prev, t)
        if not n:
            break
        out.append(n)
        prev, t = n, n + timedelta(seconds=1)
    return out


def occurrences(expr: str | None, run_once_at: datetime | None, start: datetime, end: datetime,
                limit: int = 400) -> list[datetime]:
    if run_once_at:
        return [run_once_at] if start <= run_once_at < end else []
    trig = make_trigger(expr)
    out, prev, t = [], None, start
    while len(out) < limit:
        n = trig.get_next_fire_time(prev, t)
        if not n or n >= end:
            break
        out.append(n)
        prev, t = n, n + timedelta(seconds=1)
    return out


# ── registracija ─────────────────────────────────────────────────────────────
def _job_id(sid: str) -> str:
    return f"sch_{sid}"


def register(row: dict):
    sid = str(row["id"])
    if not row["active"]:
        unregister(sid)
        return
    if row.get("run_once_at"):
        if row["run_once_at"] <= now_local():
            unregister(sid)
            return
        trigger = DateTrigger(run_date=row["run_once_at"], timezone=tz())
    else:
        trigger = make_trigger(row["cron_expression"])
    _scheduler().add_job(_fire, trigger=trigger, args=[sid], id=_job_id(sid), replace_existing=True,
                         misfire_grace_time=MISFIRE_SEC.get(row["category"], 300))


def unregister(sid: str):
    try:
        _scheduler().remove_job(_job_id(str(sid)))
    except JobLookupError:
        pass


# AUTO_EVENTS_V2: jednokratni poslovi drugih modula (automatizacija: "traje N min", cekanje na
# zauzet server) idu u ISTI deljeni scheduler -- jedno mesto za sve sto se izvrsava u vremenu
def run_at(job_id: str, when: datetime, func, args: list, grace_sec: int = 3600):
    _scheduler().add_job(func, trigger=DateTrigger(run_date=when, timezone=tz()), args=args,
                         id=job_id, replace_existing=True, misfire_grace_time=grace_sec)


def cancel_job(job_id: str):
    try:
        _scheduler().remove_job(job_id)
    except JobLookupError:
        pass


def get_next(sid: str):
    j = _scheduler().get_job(_job_id(str(sid)))
    return j.next_run_time if j else None


async def load_all():
    n = 0
    for r in await fetch("SELECT * FROM schedules WHERE active"):
        try:
            register(dict(r)); n += 1
        except Exception as e:
            logger.error(f"Raspored {r['id']} ({r['name']}) nije registrovan: {e}")
    logger.info(f"Zakazivanje: {n} aktivnih rasporeda")
    from app.services import events   # AUTO_EVENTS_V2: cekanja automatizacije posle restarta
    await events.recover_pending()


# ── izvrsavanje ──────────────────────────────────────────────────────────────
def _handler(category: str):
    if category == "script":
        from app.services import scheduler as h
    else:
        from app.services import patch_schedule as h
    return h


async def _fire(sid: str):
    """APScheduler: zakazano vreme rasporeda."""
    occ = now_local().replace(second=0, microsecond=0)
    row = await fetchrow("SELECT * FROM schedules WHERE id=$1", sid)
    if not row or not row["active"]:
        return
    row = dict(row)
    if row.get("run_once_at"):
        # jednokratno: posle pokretanja se samo iskljucuje
        await execute("UPDATE schedules SET active=false WHERE id=$1", sid)
        unregister(sid)
    try:
        await _handler(row["category"]).fire(row, occ, manual=False)
    except Exception:
        logger.exception(f"Raspored {row['name']} ({sid}) nije pokrenut")


async def run_now(row: dict, user: dict | None) -> dict:
    return await _handler(row["category"]).fire(dict(row), now_local().replace(microsecond=0),
                                                manual=True, user=user)


async def recover():
    """Posle restarta: izvrsavanja skripti koja su ostala 'running' dobijaju stvarni ishod;
    patching izvrsavanja zatvara patch_schedule.recover()."""
    try:
        for r in await fetch("""SELECT sr.id, e.status FROM schedule_runs sr
                                LEFT JOIN executions e ON e.id = sr.execution_id
                                WHERE sr.category='script' AND sr.status IN ('queued','running')"""):
            st = r["status"] if r["status"] in ("done", "failed", "cancelled") else "interrupted"
            await execute("UPDATE schedule_runs SET status=$2, finished_at=COALESCE(finished_at, NOW()) WHERE id=$1",
                          r["id"], st)
    except Exception as e:
        logger.error(f"schedules recover: {e}")
    from app.services import patch_schedule
    await patch_schedule.recover()


# ── pomocno za ostale module ─────────────────────────────────────────────────
async def scripts_due_soon(server_id: str, minutes: int) -> str | None:
    """Naziv zakazane skripte koja na serveru pocinje u narednih N minuta (prioritet skripti)."""
    limit = now_local() + timedelta(minutes=minutes)
    for j in await fetch("""SELECT id, name FROM schedules
                            WHERE category='script' AND active AND $1::uuid = ANY(server_ids)""", server_id):
        nr = get_next(str(j["id"]))
        if nr and nr <= limit:
            return j["name"]
    return None

# app/services/nas_poller.py
# NAS kategorija (odluka 7.12.2026) -- opsta logika nezavisna od izvora, po
# obrascu ups_poller.py: scheduler tik, per-uredjaj poll_interval_sec,
# debounce SAMO za offline, upis stanja i metrika, audit + notify.
#
# Izvori su adapteri (truenas.py, synology.py, qnap.py) sa ugovorom
#     async def fetch(nas: dict) -> dict
# koji vraca {"identity", "metrics", "pools", "disks", "alerts"} (vidi
# truenas.py), a na gresku dize izuzetak -> offline.
#
# Pravila (Ivanove odluke 7.12.2026):
#   - problem sa pool-om (pool nije ONLINE/healthy, los vdev, disk u pool-u
#     nije ONLINE) -> upozorenje + JEDAN hitan mejl pri nastanku i jedan pri
#     oporavku (nas_devices.pool_alarm pamti stanje), ne pri svakom poll-u
#   - greske diska (R/W/C), greske scrub-a, popunjenost pool-a >= praga,
#     temperatura diska >= praga, aktivan alarm izvora (WARNING+, nije
#     dismissed ni one_shot) -> upozorenje (digest)
#   - pragovi: globalni u config.py, po NAS-u prepisivi (NULL = globalni, 0 = ne prati)
#   - novi alarm izvora nivoa WARNING+ -> audit (nas.alert) + mejl u digestu
#   - INFO alarmi se ignorisu

import asyncio
import json
import logging
import time

from app.config import get_settings
from app.database import fetch, fetchrow, execute
from app.services.bgtasks import create_bg_task
from app.services.monitor import scheduler
from app.services.ws_manager import ws_manager

logger = logging.getLogger(__name__)

POLL_TICK_SEC     = 5
POLL_WATCHDOG_SEC = 45
MAX_PARALLEL      = 5
TEMP_HYST_C       = 2     # temperatura: upozorenje se skida tek ispod (prag - 2 °C)
CAP_HYST_PCT      = 1     # popunjenost: skida se tek ispod (prag - 1 %)
BAD_STATES        = {"DEGRADED", "FAULTED", "OFFLINE", "UNAVAIL", "REMOVED"}

_last_polled: dict[str, float] = {}
_status_pending: dict[str, dict] = {}
_in_flight: set[str] = set()
# histereza: nas_id -> skup aktivnih upozorenja ("temp:ada0", "cap:ZFS_Pool")
_hyst: dict[str, set] = {}


# NAS_CONTRACT_V1 (8.12.2026): ugovor adaptera -- svako polje uvek postoji
# (None = izvor ne daje podatak), da prikaz ne zavisi od izvora. 'health'
# ('ok'/'warning'/'problem') je NAMERNO van podrazumevanih: kad ga izvor ne
# postavi, evaluate() primenjuje ZFS pravila (TrueNAS).
IDENTITY_FIELDS = {
    "version": None, "hostname": None, "model": None, "cpu_model": None, "cores": None,
    "physmem": None, "serial": None, "cpu_temp": None, "sys_temp": None,
    "update_available": None,              # True / False / None = izvor ne kaze
}
POOL_FIELDS = {
    "name": None, "kind": "pool",          # pool / volumen / RAID grupa ...
    "boot": False, "status": None, "layout": None, "size": None, "allocated": None,
    "capacity_pct": None,
    "assigned": False,                     # ceo prostor dodeljen volumenima (popunjenost se ne racuna)
    "scrub": None, "bad_vdevs": [],
}
DISK_FIELDS = {
    "name": None, "model": None, "serial": None, "size": None, "type": None, "slot": None,
    "pool": None, "role": None, "status": None, "status_text": None,
    "read_errors": None, "write_errors": None, "checksum_errors": None, "bad_sectors": None,
    "error_text": None,                    # greske kako ih izvor opisuje; None -> R/W/C ili "—"
    "temperature": None,
}


def conform(r: dict) -> dict:
    """Dopunjuje rezultat adaptera svim poljima ugovora (postojece vrednosti ostaju)."""
    r["identity"] = {**IDENTITY_FIELDS, **(r.get("identity") or {})}
    r["pools"] = [{**POOL_FIELDS, **p} for p in (r.get("pools") or [])]
    r["disks"] = [{**DISK_FIELDS, **d} for d in (r.get("disks") or [])]
    r.setdefault("metrics", {}); r.setdefault("alerts", []); r.setdefault("warnings", [])
    return r


def _adapters() -> dict:
    from app.services import truenas, synology, qnap
    return {"truenas": truenas.fetch, "synology": synology.fetch, "qnap": qnap.fetch}   # NAS_QNAP_V1


def _threshold(nas: dict, col: str, default: int) -> int:
    v = nas.get(col)
    return default if v is None else int(v)


def evaluate(nas: dict, r: dict, active: set) -> tuple[str, list[str], list[str], set]:
    """-> (status, problemi_pool-a, ostala_upozorenja, novi skup histereze).
    Cista funkcija (bez baze) -- testira se zasebno."""
    cfg = get_settings()
    cap_thr  = _threshold(nas, "warn_pool_pct", cfg.nas_warn_pool_pct)
    temp_thr = _threshold(nas, "warn_disk_temp_c", cfg.nas_warn_disk_temp_c)
    pool_problems, warns, new_active = [], [], set()

    for p in r.get("pools") or []:
        name = p.get("name")
        st = (p.get("status") or "").upper()
        kind = p.get("kind") or "pool"
        # NAS_SYNO_V1: izvor moze sam da proceni zdravlje ('ok'/'warning'/'problem'),
        # npr. Synology RAID stanja -- tada se ZFS pravila ispod ne primenjuju
        if "health" in p:
            if p["health"] == "problem":
                pool_problems.append(f"{kind} {name}: {p.get('status')}")
            elif p["health"] == "warning":
                warns.append(f"{kind} {name}: {p.get('status')}")
        elif st != "ONLINE" or p.get("healthy") is False:
            detail = f" ({p['status_detail']})" if p.get("status_detail") else ""
            pool_problems.append(f"pool {name}: {p.get('status')}{detail}")
        elif p.get("bad_vdevs"):            # pool sam ONLINE, a vdev nije -- retko, ali prijavi
            pool_problems.append(f"pool {name}: {', '.join(p['bad_vdevs'])}")
        sc = p.get("scrub") or {}
        if sc.get("errors"):
            warns.append(f"pool {name}: scrub našao {sc['errors']} grešaka")
        cap = p.get("capacity_pct")
        if cap_thr and cap is not None:
            key = f"cap:{name}"
            on = cap >= cap_thr or (key in active and cap >= cap_thr - CAP_HYST_PCT)
            if on:
                new_active.add(key)
                warns.append(f"{kind} {name}: popunjen {cap:.0f}% (prag {cap_thr}%)")

    for d in r.get("disks") or []:
        name = d.get("name")
        if "health" in d:                    # NAS_SYNO_V1: procena izvora
            if d["health"] == "problem":
                pool_problems.append(f"disk {name}: {d.get('status_text') or d.get('status')}")
            elif d["health"] == "warning":
                warns.append(f"disk {name}: {d.get('status_text') or d.get('status')}")
        elif d.get("pool") and (d.get("status") or "").upper() in BAD_STATES:
            pool_problems.append(f"disk {name} ({d['pool']}): {d['status']}")
        errs = (d.get("read_errors") or 0, d.get("write_errors") or 0, d.get("checksum_errors") or 0)
        if any(errs):
            warns.append(f"disk {name}: greške R/W/C {errs[0]}/{errs[1]}/{errs[2]}")
        if d.get("bad_sectors"):
            warns.append(f"disk {name}: {d['bad_sectors']} loših sektora")
        t = d.get("temperature")
        if temp_thr and t is not None:
            key = f"temp:{name}"
            on = t >= temp_thr or (key in active and t >= temp_thr - TEMP_HYST_C)
            if on:
                new_active.add(key)
                warns.append(f"disk {name}: {t:.0f} °C (prag {temp_thr} °C)")

    for a in r.get("alerts") or []:
        if not a.get("dismissed") and not a.get("one_shot"):
            warns.append(f"{a['level']}: {a['text']}")

    warns.extend(r.get("warnings") or [])   # NAS_SYNO_V1/NAS_QNAP_V1: sistem/napajanje/ventilatori/CPU

    status = "warning" if (pool_problems or warns) else "online"
    return status, pool_problems, warns, new_active


def _confirm_status(nas_id: str, old_status: str | None, raw_status: str) -> str | None:
    """Kao ups_poller: ne-offline statusi odmah, offline kroz debounce."""
    uid = str(nas_id)
    if raw_status != "offline":
        _status_pending.pop(uid, None)
        return raw_status if raw_status != old_status else None
    if not old_status or old_status == "unknown":
        _status_pending.pop(uid, None)
        return raw_status
    if old_status == "offline":
        _status_pending.pop(uid, None)
        return None
    pending = _status_pending.get(uid)
    if pending and pending["candidate"] == raw_status:
        pending["count"] += 1
    else:
        pending = {"candidate": raw_status, "count": 1}
    _status_pending[uid] = pending
    if pending["count"] >= get_settings().status_debounce_polls:
        _status_pending.pop(uid, None)
        return raw_status
    return None


async def _audit(nas: dict, action: str, details: dict, success: bool = True, err: str | None = None):
    from app.services.audit import log_event
    create_bg_task(log_event(
        action, tenant_id=str(nas["tenant_id"]), resource_type="nas", resource_id=str(nas["id"]),
        details={"name": nas["name"], **details}, success=success, error_message=err,
    ))


async def _broadcast(nas: dict, status: str, error: str | None):
    await ws_manager.broadcast("nas_status", {
        "nasId": str(nas["id"]), "tenantId": str(nas["tenant_id"]),
        "status": status, "error": error,
    }, tenant_id=str(nas["tenant_id"]))


async def _status_transition(nas: dict, old: str, new: str, reason: str | None, notify: bool = True):
    from app.services.notify import notify_nas_status
    is_recovery = new == "online" and old in ("warning", "offline")
    await _audit(nas, "nas.recovery" if is_recovery else f"nas.status_{new}",
                 {"from": old, "to": new, "reason": reason},
                 success=(new != "offline"), err=(reason if new != "online" else None))
    if notify:
        n = dict(nas); n["last_error"] = reason
        create_bg_task(notify_nas_status(n, old, new))


async def _process_alerts(nas: dict, alerts: list, status_changed_to_warning: bool):
    """Novi alarmi izvora (WARNING+) posle prethodnog poll-a -> audit + mejl
    u digestu. Prvi poll samo pamti postojece (bez dogadjaja)."""
    from app.services.notify import notify_nas_event
    current = [a["id"] for a in alerts if a.get("id")]
    seen = nas.get("seen_alerts")
    if isinstance(seen, str):
        seen = json.loads(seen)
    if seen is not None:
        seen_set = set(seen)
        for a in alerts:
            if not a.get("id") or a["id"] in seen_set or a.get("dismissed"):
                continue
            await _audit(nas, "nas.alert", {"level": a["level"], "klass": a.get("klass"),
                                            "text": a["text"], "one_shot": a.get("one_shot"), "at": a.get("at")},
                         success=False, err=a["text"][:300])
            # aktivan (ne one_shot) alarm koji je upravo prebacio NAS u warning je
            # vec u mejlu upozorenja -- ne salje se dvaput
            if a.get("one_shot") or not status_changed_to_warning:
                create_bg_task(notify_nas_event(nas, f"{a['level']}: {a['text']}"))
    if seen is None or set(current) != set(seen or []):
        await execute("UPDATE nas_devices SET seen_alerts=$1::text::jsonb WHERE id=$2",
                      json.dumps(current), nas["id"])


async def _poll_and_save(nas: dict):
    from app.services.notify import notify_nas_pool
    uid = nas["id"]
    old_status = nas.get("status")
    source = nas.get("source") or "truenas"
    try:
        adapter = _adapters().get(source)
        if adapter is None:
            raise ValueError(f"Nepoznat izvor: {source}")
        r = conform(await adapter(nas))   # NAS_CONTRACT_V1
    except Exception as e:
        err = (str(e) or type(e).__name__)[:500]   # neki izuzeci nemaju poruku
        logger.warning(f"NAS poll ({source}) neuspeo za {nas.get('name', uid)}: {err}")
        confirmed = _confirm_status(uid, old_status, "offline")
        display = confirmed or old_status or "offline"
        await execute("UPDATE nas_devices SET status=$1, last_error=$2 WHERE id=$3", display, err, uid)
        await _broadcast(nas, display, err)
        if confirmed and old_status and old_status not in ("offline", "unknown"):
            await _status_transition(nas, old_status, "offline", err)
        return

    suid = str(uid)
    status, pool_problems, warns, active = evaluate(nas, r, _hyst.get(suid, set()))
    _hyst[suid] = active
    reason = "; ".join(pool_problems + warns)[:1000] or None
    confirmed = _confirm_status(uid, old_status, status)
    display = confirmed or old_status or status

    # NAS_POOLKEYS_V1 (Ivanova odluka 7.12.2026): SVAKI NOV problem sa pool-om
    # (ili diskom koji ga ugrozava) salje JEDAN hitan mejl; dok isti problemi
    # traju nema novih mejlova; kad se svi otklone -- jedan mejl o oporavku.
    had_pool = bool(nas.get("pool_alarm"))
    has_pool = bool(pool_problems)
    prev_keys = nas.get("pool_problem_keys")
    if isinstance(prev_keys, str):
        prev_keys = json.loads(prev_keys)
    if prev_keys is None:                    # instalacija pre NAS_POOLKEYS_V1
        prev_keys = list(pool_problems) if had_pool else []
    new_problems = [x for x in pool_problems if x not in set(prev_keys)]
    pool_flip = bool(new_problems) or (had_pool and not has_pool)
    if new_problems:
        txt = "; ".join(new_problems)
        await _audit(nas, "nas.pool_problem", {"reason": txt}, success=False, err=txt)
        create_bg_task(notify_nas_pool(nas, True, txt))
    elif had_pool and not has_pool:
        txt = "Pool-ovi i diskovi ponovo ispravni"
        await _audit(nas, "nas.pool_ok", {"reason": txt})
        create_bg_task(notify_nas_pool(nas, False, txt))

    ident, m = r.get("identity") or {}, r.get("metrics") or {}
    temps = [d["temperature"] for d in r.get("disks") or [] if d.get("temperature") is not None]
    max_temp = max(temps) if temps else None
    await execute(
        """UPDATE nas_devices
           SET status=$1, last_error=$2, pool_alarm=$3, version=$4, hostname=$5, model=$6,
               cpu_model=$7, cores=$8, physmem=$9, uptime_sec=$10,
               pools=$11::text::jsonb, disks=$12::text::jsonb, alerts=$13::text::jsonb,
               load1=$14, max_disk_temp=$15, pool_problem_keys=$17::text::jsonb,
               info=$18::text::jsonb, last_seen_at=NOW()
           WHERE id=$16""",
        display, reason, has_pool, ident.get("version"), ident.get("hostname"), ident.get("model"),
        ident.get("cpu_model"), ident.get("cores"), ident.get("physmem"), m.get("uptime_sec"),
        json.dumps(r.get("pools") or []), json.dumps(r.get("disks") or []),
        json.dumps(r.get("alerts") or []), m.get("load1"), max_temp, uid,
        json.dumps(pool_problems), json.dumps(ident),
    )
    await execute(
        """INSERT INTO nas_metrics (nas_id, status, load1, load5, load15, max_disk_temp, cpu_temp, sys_temp)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)""",   # NAS_HIST_V1: + cpu_temp, sys_temp
        uid, display, m.get("load1"), m.get("load5"), m.get("load15"), max_temp,
        ident.get("cpu_temp"), ident.get("sys_temp"),
    )
    for p in r.get("pools") or []:
        if p.get("capacity_pct") is None:
            continue
        await execute(
            """INSERT INTO nas_pool_metrics (nas_id, pool_name, capacity_pct, allocated, size)
               VALUES ($1,$2,$3,$4,$5)""",
            uid, p["name"], p["capacity_pct"], p.get("allocated"), p.get("size"),
        )
    await _broadcast(nas, display, reason)

    changed_to_warning = False
    if confirmed and old_status and old_status != confirmed:
        if not (old_status == "unknown" and confirmed == "online"):
            # prelaz warning<->online izazvan SAMO pool-om vec ima hitan pool mejl
            only_pool = pool_flip and not warns and confirmed in ("warning", "online") \
                        and old_status in ("warning", "online", "unknown")
            await _status_transition(nas, old_status, confirmed, reason, notify=not only_pool)
            changed_to_warning = confirmed == "warning"

    try:
        await _process_alerts(nas, r.get("alerts") or [], changed_to_warning)
    except Exception:
        logger.exception(f"NAS: greska obrade alarma za {nas.get('name', uid)}")


async def _poll_guarded(nas: dict):
    uid = str(nas["id"])
    _last_polled[uid] = time.time()
    _in_flight.add(uid)
    try:
        await asyncio.wait_for(_poll_and_save(nas), timeout=POLL_WATCHDOG_SEC)
    except Exception:
        logger.exception(f"NAS: neocekivana greska za {nas.get('name', nas.get('id'))}")
    finally:
        _in_flight.discard(uid)


_sem: asyncio.Semaphore | None = None


async def _run_limited(nas: dict):
    global _sem
    if _sem is None:
        _sem = asyncio.Semaphore(MAX_PARALLEL)
    async with _sem:
        await _poll_guarded(nas)


def _prune(active_ids: set[str]):
    for cache in (_last_polled, _status_pending, _hyst):
        for k in [k for k in cache if k not in active_ids]:
            cache.pop(k, None)


async def poll_nas_all():
    """Neblokirajuci tik (obrazac snmp.poll_snmp_all): dospeli uredjaji se
    pokrecu kao taskovi, tik ne ceka najsporiji uredjaj -> nema preskocenih tikova."""
    try:
        rows = await fetch("SELECT * FROM nas_devices WHERE active=true ORDER BY tenant_id, id")
    except Exception as e:
        logger.error(f"NAS: greska dohvatanja uredjaja: {e}")
        return
    _prune({str(r["id"]) for r in rows})
    now = time.time()
    for r in rows:
        uid = str(r["id"])
        if uid in _in_flight:
            continue
        last = _last_polled.get(uid)
        if last is None or (now - last) >= r["poll_interval_sec"]:
            _in_flight.add(uid)
            _last_polled[uid] = now
            create_bg_task(_run_limited(dict(r)))


async def poll_nas_single(nas_id: str):
    row = await fetchrow("SELECT * FROM nas_devices WHERE id=$1 AND active=true", nas_id)
    if not row:
        raise ValueError("NAS nije pronadjen")
    await _poll_guarded(dict(row))
    return {"ok": True}


def start():
    scheduler.add_job(poll_nas_all, "interval", seconds=POLL_TICK_SEC, id="nas_poll")
    logger.info(f"NAS monitoring pokrenut (tick: {POLL_TICK_SEC}s, izvori: {', '.join(_adapters())})")

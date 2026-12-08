# app/services/qnap.py
# QNAP ADAPTER za nas_poller.py (NAS_QNAP_V1, 8.12.2026) -- SNMP v2c/v3.
# Potvrdjeno na TS-253Be, QTS 5.2.11.3661.
#
# Izvori (QNAP MIB paket: QTS-MIB 1.3.6.1.4.1.55062 + NAS-MIB 1.3.6.1.4.1.24681):
#   - skalari sistema: QTS-MIB system (55062.1.12.x) -- model, firmver,
#     ažuriranje, temperature, napajanje, uptime. QNAP agent ih PRESKACE u
#     walk-u (GETNEXT), ali odgovara na GET -- zato se citaju iskljucivo GET-om.
#   - diskovi, RAID grupe, volumeni, ventilatori, napajanja, kucista:
#     NAS-MIB storageSystemEx (24681.1.4.1.1.1...) -- dokumentovano, numericki
#     SMART i global spare, ID kucista
#   - serijski brojevi diskova: QTS-MIB diskTable (55062.1.10.2, kolona 5) --
#     spaja se po indeksu, samo kad se diskID poklapa
#   - tabela pool-ova postoji u MIB-u, ali QTS 5.2 je ne vraca -> pool = RAID
#     grupa (sav prostor dodeljen volumenima, kao Synology storage pool)
#   - UCD (load) QNAP ne izlaze -> load se ne prikazuje
#   - STARI QTS (NAS_QNAP_LEGACY_V1, potvrdjeno na TS-239 / QTS 4.2.6): nema
#     QTS-MIB ni storageSystemEx -> rezerva na NAS-MIB systemInfoEx
#     (24681.1.3.x): model/uptime/temperature, diskovi (.11), volumeni (.17,
#     velicina u KiB), ventilatori (.15, samo brzina); verzija iz sysDescr.
#     Nema RAID tabele (volumen JE RAID, npr. "Mirror Disk Volume"), napajanja,
#     serijskih brojeva ni oznake azuriranja.
#
# Pravila (Ivanove odluke 8.12.2026, po uzoru na Synology):
#   - problem (hitan mejl, jednom po novom problemu): RAID Degraded/Failed/
#     Not active; volumen u gresci / unmounted / read-only; disk SMART
#     Abnormal ili Error
#   - upozorenje: RAID Rebuilding/Synchronizing/Migrating i ostala stanja koja
#     nisu Ready; disk SMART Warning; ventilator/napajanje Fail; CPU >= 80 °C
#   - samo prikaz: temperatura sistema, brzina ventilatora, RAID nivo,
#     dostupno azuriranje firmvera (firmwareUpgradeAvailable 1 = ima, potvrdjeno)
#   - popunjenost se proverava samo za volumene
#   - kucista BOOT/USB se ne prikazuju kao kucista; diskovi u ekstenziji
#     (enclosureID != 0) dobijaju prefiks modela kucista

import logging

from pysnmp.hlapi.v3arch.asyncio import (
    UdpTransportTarget, ContextData, ObjectType, ObjectIdentity, get_cmd,
)

from app.services.snmp import _get_engine, _build_auth, _walk_column, SNMPError
from app.services.ups_snmp import _val
from pyasn1.type import univ

logger = logging.getLogger(__name__)

SNMP_TIMEOUT_SEC = 4
SNMP_RETRIES     = 1
QTS = "1.3.6.1.4.1.55062.1"
EX  = "1.3.6.1.4.1.24681.1.4.1.1.1"     # NAS-MIB storageSystemEx -> nasStorage
CPU_TEMP_WARN_C = 80

SCALARS = {
    "sysName":         "1.3.6.1.2.1.1.5.0",
    "model":           f"{QTS}.12.3.0",
    "serial":          f"{QTS}.12.5.0",
    "firmware":        f"{QTS}.12.6.0",
    "upgrade":         f"{QTS}.12.7.0",
    "cpuTemp":         f"{QTS}.12.10.0",
    "sysTemp":         f"{QTS}.12.11.0",
    "totalMem":        f"{QTS}.12.13.0",
    "powerStatus":     f"{QTS}.12.19.0",
    "uptime":          f"{QTS}.12.21.0",
    "hrSystemUptime":  "1.3.6.1.2.1.25.1.1.0",          # rezerva za uptime
    "sysDescr":        "1.3.6.1.2.1.1.1.0",             # "Linux TS-239 4.2.6" -> verzija (stari QTS)
    # NAS-MIB systemInfoEx (stari QTS, a postoji i na novom)
    "lgUptime":        "1.3.6.1.4.1.24681.1.3.4.0",
    "lgCpuTemp":       "1.3.6.1.4.1.24681.1.3.5.0",
    "lgSysTemp":       "1.3.6.1.4.1.24681.1.3.6.0",
    "lgModel":         "1.3.6.1.4.1.24681.1.3.12.0",
}
TABLES = {
    # naziv: (osnovni OID tabele, {kolona: broj})
    "encl":  (f"{EX}.1.1.2.1", {"id": 2, "model": 3, "serial": 4, "name": 6, "temp": 7}),
    "fan":   (f"{EX}.1.2.2.1", {"id": 2, "encl": 3, "status": 4, "speed": 5}),
    "power": (f"{EX}.1.3.2.1", {"id": 2, "encl": 3, "status": 4}),
    "disk":  (f"{EX}.1.5.2.1", {"id": 2, "encl": 3, "summary": 4, "smart": 5, "temp": 6,
                                "spare": 7, "model": 8, "capacity": 9}),
    "raid":  (f"{EX}.2.1.2.1", {"id": 2, "capacity": 3, "free": 4, "status": 5, "level": 7}),
    "vol":   (f"{EX}.2.3.2.1", {"id": 2, "capacity": 3, "free": 4, "status": 5,
                                "ssd_cache": 6, "thin": 7, "name": 8}),
    "qdisk": (f"{QTS}.10.2.1", {"id": 2, "serial": 5}),
}
LG = "1.3.6.1.4.1.24681.1.3"
LEGACY_TABLES = {   # NAS_QNAP_LEGACY_V1
    "lgdisk": (f"{LG}.11.1", {"descr": 2, "temp": 3, "status": 4, "model": 5, "capacity": 6, "smart": 7}),
    "lgvol":  (f"{LG}.17.1", {"descr": 2, "fs": 3, "total": 4, "free": 5, "status": 6}),
    "lgfan":  (f"{LG}.15.1", {"descr": 2, "speed": 3}),
}
HD_STATUS = {0: "Ready", -4: "Unknown", -5: "No disk", -6: "Invalid", -9: "R/W error"}
SMART = {0: "Good", 1: "Warning", 2: "Abnormal", -1: "Error"}
SKIP_ENCL = {"BOOT", "USB"}

# stanja su tekst; klasifikacija po kljucnim recima (mala slova)
RAID_PROBLEM = ("degrad", "fail", "error", "crash", "not active", "inactive")
VOL_PROBLEM  = ("error", "fail", "unmount", "not active", "inactive", "read only", "read-only", "crash")
OK_STATES    = ("ready", "good", "normal")


class QnapError(Exception):
    pass


def _qval(v):
    """Kao ups_snmp._val, ali tekst dekodira iz bajtova: stari QTS vraca model
    diska sa '\n' na kraju, pa ga prettyPrint() prikaze kao hex (QNAP_STR_FIX)."""
    if v is not None and hasattr(v, "asOctets") and not isinstance(v, univ.Integer):
        try:
            t = v.asOctets().decode("utf-8", errors="replace").replace("\x00", "").strip()
            return t or None
        except Exception:
            pass
    return _val(v)


async def _target(nas: dict):
    return await UdpTransportTarget.create(
        (str(nas["host"]), int(nas.get("port") or 161)),
        timeout=SNMP_TIMEOUT_SEC, retries=SNMP_RETRIES)


async def _get(engine, auth, target, oids: list[str]) -> list:
    err_ind, err_status, _, var_binds = await get_cmd(
        engine, auth, target, ContextData(), *[ObjectType(ObjectIdentity(o)) for o in oids], lookupMib=False)
    if err_ind:
        raise SNMPError(str(err_ind))
    if err_status:
        # stariji agenti vrate gresku za ceo zahtev ako jedan OID ne postoji
        # (noSuchName) -> pojedinacni GET, nepostojeci = None
        if len(oids) == 1:
            return [None]
        out = []
        for o in oids:
            out.extend(await _get(engine, auth, target, [o]))
        return out
    return [_qval(vb[1]) for vb in var_binds]


async def _walk_tables(engine, auth, target, spec: dict) -> dict:
    tables = {}
    for tname, (base, cols) in spec.items():
        tables[tname] = {}
        for key, col in cols.items():
            try:
                tables[tname][key] = {i: _qval(v) for i, v in
                                      (await _walk_column(engine, target, auth, f"{base}.{col}")).items()}
            except SNMPError:
                tables[tname][key] = {}
    return tables


async def snmp_read(nas: dict) -> tuple[dict, dict]:
    """-> (skalari, tabele {naziv: {kolona: {idx: v}}}); tabele["legacy"] = True za stari QTS."""
    engine, auth = _get_engine(), _build_auth(nas)
    target = await _target(nas)
    names = list(SCALARS)
    sc = dict(zip(names, await _get(engine, auth, target, list(SCALARS.values()))))
    tables = await _walk_tables(engine, auth, target, TABLES)
    tables["legacy"] = False
    if not tables["disk"].get("id") and sc.get("firmware") is None:
        # NAS_QNAP_LEGACY_V1: stari QTS -- samo NAS-MIB systemInfoEx
        tables.update(await _walk_tables(engine, auth, target, LEGACY_TABLES))
        tables["legacy"] = True
        if not tables["lgdisk"].get("descr") and sc.get("lgModel") is None:
            raise QnapError("Uređaj odgovara na SNMP, ali ne izlaže QNAP MIB (1.3.6.1.4.1.55062 / 24681) -- nije QNAP?")
    return sc, tables


def _rows(t: dict) -> list[dict]:
    """{kolona: {idx: v}} -> lista redova sortirana po indeksu (svaki red ima 'idx')."""
    idxs = sorted(set().union(*[set(c) for c in t.values()])) if t else []
    return [{"idx": i, **{k: c.get(i) for k, c in t.items()}} for i in idxs]


def _classify(status, problem_words) -> str:
    s = str(status or "").strip().lower()
    if not s or any(s.startswith(w) for w in OK_STATES):
        return "ok"
    if any(w in s for w in problem_words):
        return "problem"
    return "warning"


def _int(v):
    return v if isinstance(v, int) else None


def _vol_unit(size, raid_total: int) -> int:
    """volumeCapacity/FreeSize su po MIB-u u bajtovima, ali QTS 5.2 vraca KiB
    (TS-253Be: 947954016 za volumen od ~904 GiB na RAID-u od 990006738944 B).
    Ako je vrednost x1024 i dalje u granicama RAID prostora (a sama vrednost je
    mnogo manja od njega) -> KiB; bez RAID podatka vrednost ostaje kakva jeste."""
    if not size:
        return 1
    if raid_total:
        return 1024 if (size * 1024 <= raid_total * 1.05 and size < raid_total / 100) else 1
    return 1


def _legacy_version(descr) -> str | None:
    """sysDescr "Linux TS-239 4.2.6" -> "4.2.6" (poslednja rec ako lici na verziju)."""
    w = str(descr or "").split()
    return w[-1] if len(w) >= 3 and w[-1][:1].isdigit() else None


def normalize_legacy(sc: dict, tb: dict) -> dict:
    """NAS_QNAP_LEGACY_V1: stari QTS (4.2.x) -- NAS-MIB systemInfoEx."""
    pools = []
    for r in _rows(tb.get("lgvol", {})):
        # velicina je u KiB (3844166332 = "3.58 TB" na TS-239, kao i na QTS 5)
        total, free = _int(r.get("total")), _int(r.get("free"))
        size = total * 1024 if total and total > 0 else None
        used = size - free * 1024 if (size and free is not None) else None
        name = str(r.get("descr") or f"volumen {r['idx']}").strip().strip("[]")
        pools.append({
            "name": name, "kind": "volumen", "boot": False,
            "status": str(r.get("status") or "?"),
            # volumen je ovde ujedno i RAID -> RAID problemi su problemi volumena
            "health": _classify(r.get("status"), VOL_PROBLEM + RAID_PROBLEM),
            "layout": str(r.get("fs") or "").strip(), "size": size, "allocated": used,
            "capacity_pct": round(used * 100 / size, 1) if (size and used is not None) else None,
            "scrub": None, "bad_vdevs": [],
        })
    disks = []
    for r in _rows(tb.get("lgdisk", {})):
        st = r.get("status")
        if st == -5:                       # prazan slot
            continue
        smart = str(r.get("smart") or "").strip()
        sl = smart.lower()
        if st in (-6, -9) or sl.startswith("abnormal") or sl.startswith("error"):
            health = "problem"
        elif sl.startswith("warn") or st == -4:
            health = "warning"
        else:
            health = "ok"
        temp = _int(r.get("temp"))
        disks.append({
            "name": str(r.get("descr") or f"HDD{r['idx']}").strip(),
            "model": (str(r["model"]).strip() if r.get("model") else None),
            "serial": None, "size": _int(r.get("capacity")), "type": None,
            "slot": None, "pool": None, "role": None, "vdev": None,
            "status": (smart or HD_STATUS.get(st, "")).upper() or None,
            "status_text": f"{HD_STATUS.get(st, st)}, SMART {smart or '?'}",
            "health": health,
            "read_errors": None, "write_errors": None, "checksum_errors": None,
            "bad_sectors": None, "error_text": None, "remain_life": None,
            "temperature": float(temp) if temp and temp > 0 else None,
        })
    warnings = []
    cpu_t = _int(sc.get("lgCpuTemp"))
    if cpu_t and cpu_t >= CPU_TEMP_WARN_C:
        warnings.append(f"CPU: {cpu_t} °C (prag {CPU_TEMP_WARN_C} °C)")
    up = sc.get("lgUptime") if isinstance(sc.get("lgUptime"), int) else sc.get("hrSystemUptime")
    model = sc.get("lgModel")
    return {
        "identity": {
            "version": _legacy_version(sc.get("sysDescr")),
            "hostname": str(sc["sysName"]) if sc.get("sysName") else None,
            "model": f"QNAP {model}" if model else None,
            "cpu_model": None, "cores": None, "physmem": None, "serial": None,
            "sys_temp": _int(sc.get("lgSysTemp")), "cpu_temp": cpu_t,
            "update_available": None, "update_text": None, "legacy": True,   # stari QTS ne kaze
        },
        "metrics": {"load1": None, "load5": None, "load15": None,
                    "uptime_sec": up // 100 if isinstance(up, int) else None},
        "pools": pools, "disks": disks, "alerts": [], "warnings": warnings,
    }


def normalize(sc: dict, tb: dict) -> dict:
    if tb.get("legacy"):
        return normalize_legacy(sc, tb)
    encl = {r["id"]: r for r in _rows(tb.get("encl", {})) if r.get("id") is not None}

    pools = []
    for r in _rows(tb.get("raid", {})):
        size = _int(r.get("capacity"))
        level = str(r.get("level") or "").strip()
        pools.append({
            "name": str(r.get('id') or r['idx']), "kind": "RAID grupa", "assigned": True,   # NAS_CONTRACT_V1 "boot": False,
            "status": str(r.get("status") or "?"), "health": _classify(r.get("status"), RAID_PROBLEM),
            "layout": (f"RAID {level}" if level and level[0].isdigit() else level),
            "size": size if size and size > 0 else None, "allocated": None,
            # sav prostor RAID grupe je dodeljen volumenima -> popunjenost samo za volumene
            "capacity_pct": None, "scrub": None, "bad_vdevs": [],
        })
    raid_total = sum(p["size"] or 0 for p in pools)
    for r in _rows(tb.get("vol", {})):
        size, free = _int(r.get("capacity")), _int(r.get("free"))
        size = size if size and size > 0 else None
        mul = _vol_unit(size, raid_total)
        size = size * mul if size else None
        free = free * mul if free is not None else None
        used = size - free if (size and free is not None) else None
        extra = [x for x, on in (("thin", r.get("thin") == 1), ("SSD cache", r.get("ssd_cache") == 1)) if on]
        pools.append({
            "name": str(r.get("name") or f"volumen {r.get('id') or r['idx']}"), "kind": "volumen", "boot": False,
            "status": str(r.get("status") or "?"), "health": _classify(r.get("status"), VOL_PROBLEM),
            "layout": ", ".join(extra), "size": size, "allocated": used,
            "capacity_pct": round(used * 100 / size, 1) if (size and used is not None) else None,
            "scrub": None, "bad_vdevs": [],
        })

    serials = {}
    qd = {r["idx"]: r for r in _rows(tb.get("qdisk", {}))}
    disks = []
    for r in _rows(tb.get("disk", {})):
        q = qd.get(r["idx"])
        serial = str(q["serial"]).strip() if (q and q.get("id") == r.get("id") and q.get("serial")) else None
        smart = r.get("smart")
        e = encl.get(r.get("encl"))
        prefix = "" if not r.get("encl") else f"{(e or {}).get('model') or 'kućište ' + str(r.get('encl'))} "
        name = f"{prefix}Disk {r.get('id') or r['idx']}"
        health = "problem" if smart in (2, -1) else "warning" if smart == 1 else "ok"
        summary = str(r.get("summary") or "").strip() or SMART.get(smart)
        spare = r.get("spare") == 1
        temp = _int(r.get("temp"))
        disks.append({
            "name": name, "model": (str(r["model"]).strip() if r.get("model") else None),
            "serial": serial, "size": _int(r.get("capacity")), "type": None,
            "slot": None, "pool": None, "role": "global spare" if spare else None, "vdev": None,
            "status": (summary or "").upper() or None,
            "status_text": f"SMART {SMART.get(smart, smart)}" if smart is not None else summary,
            "health": health,
            # QNAP ne daje brojace gresaka -> None (prikaz "—")
            "read_errors": None, "write_errors": None, "checksum_errors": None,
            "bad_sectors": None, "error_text": None, "remain_life": None,
            "temperature": float(temp) if temp and temp > 0 else None,
        })

    warnings = []
    for r in _rows(tb.get("fan", {})):
        if r.get("status") == -1:
            warnings.append(f"ventilator {r.get('id') or r['idx']}: Fail")
    for r in _rows(tb.get("power", {})):
        if r.get("status") == -1:
            e = encl.get(r.get("encl"))
            warnings.append(f"napajanje {r.get('id') or r['idx']}"
                            f"{' (' + e['model'] + ')' if e and e.get('model') and r.get('encl') else ''}: Fail")
    if sc.get("powerStatus") == -1 and not any(w.startswith("napajanje") for w in warnings):
        warnings.append("napajanje: Fail")
    cpu_t = _int(sc.get("cpuTemp"))
    if cpu_t and cpu_t >= CPU_TEMP_WARN_C:
        warnings.append(f"CPU: {cpu_t} °C (prag {CPU_TEMP_WARN_C} °C)")

    main = next((e for e in encl.values() if e.get("id") == 0), None)
    up = sc.get("uptime") if isinstance(sc.get("uptime"), int) else sc.get("hrSystemUptime")
    mem = _int(sc.get("totalMem"))
    model = sc.get("model") or (main or {}).get("model")
    return {
        "identity": {
            "version": str(sc["firmware"]) if sc.get("firmware") else None,
            "hostname": str(sc["sysName"]) if sc.get("sysName") else None,
            "model": f"QNAP {model}" if model else None,
            "cpu_model": None, "cores": None,
            # systemTotalMem: jedinica nije potvrdjena na uredjaju -> ne prikazuje se dok se ne proveri
            "physmem": None,
            "serial": str(sc.get("serial") or (main or {}).get("serial") or "").strip() or None,
            "sys_temp": _int(sc.get("sysTemp")) if _int(sc.get("sysTemp")) else _int((main or {}).get("temp")),
            "cpu_temp": cpu_t,
            "update_available": (sc["upgrade"] == 1) if isinstance(sc.get("upgrade"), int) else None,
            "update_text": "dostupno" if sc.get("upgrade") == 1 else None,
            "total_mem_raw": mem,
        },
        "metrics": {
            "load1": None, "load5": None, "load15": None,
            "uptime_sec": up // 100 if isinstance(up, int) else None,
        },
        "pools": pools, "disks": disks, "alerts": [], "warnings": warnings,
    }


async def fetch(nas: dict) -> dict:
    """Ugovor adaptera (vidi nas_poller.py)."""
    sc, tb = await snmp_read(nas)
    return normalize(sc, tb)

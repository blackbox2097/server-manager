# app/services/synology.py
# Synology ADAPTER za nas_poller.py (NAS_SYNO_V1, 7.12.2026) -- SNMP v2c/v3,
# SYNOLOGY-SYSTEM/DISK/RAID-MIB (1.3.6.1.4.1.6574) + HOST-RESOURCES + UCD.
# Potvrdjeno na RS1221+ sa RX418, DSM 7.4-90080.
#
# Engine i auth su ZAJEDNICKI sa snmp.py (singleton SnmpEngine, _build_auth);
# kolone nas_devices.snmp_version/community_enc/v3_* imaju ista imena.
#
# Pravila (Ivanove odluke 7.12.2026):
#   - Storage Pool je uvek ~100 % "zauzet" (ceo dodeljen volumenu) -> popunjenost
#     se proverava SAMO za volumene
#   - hot spare disk ima status "Not Initialized" -- to je normalno
#   - SNMP ne kaze koji disk je u kom pool-u -> umesto pool-a uloga (data/hotspare)
#   - problem (hitan mejl): RAID Degrade/Crashed; disk Crashed, System Partition
#     Failed ili health Failing
#   - upozorenje: RAID Repairing/Syncing i sl.; disk health Warning/Critical,
#     losi sektori; sistem/napajanje/ventilator Failed
#   - samo prikaz: DSM azuriranje dostupno, temperatura sistema, retry brojac
#   - SMART tabela (200+ redova) se ne cita -- diskHealthStatus je vec sazetak

import logging

from pysnmp.hlapi.v3arch.asyncio import (
    UdpTransportTarget, ContextData, ObjectType, ObjectIdentity, get_cmd,
)

from app.services.snmp import _get_engine, _build_auth, _walk_column, SNMPError
from app.services.ups_snmp import _val

logger = logging.getLogger(__name__)

SNMP_TIMEOUT_SEC = 4
SNMP_RETRIES     = 1
SYNO = "1.3.6.1.4.1.6574"

SCALARS = {
    "sysName":         "1.3.6.1.2.1.1.5.0",
    "hrSystemUptime":  "1.3.6.1.2.1.25.1.1.0",          # uptime NAS-a (sysUpTime je uptime snmpd-a)
    "systemStatus":    f"{SYNO}.1.1.0",
    "temperature":     f"{SYNO}.1.2.0",
    "powerStatus":     f"{SYNO}.1.3.0",
    "systemFanStatus": f"{SYNO}.1.4.1.0",
    "cpuFanStatus":    f"{SYNO}.1.4.2.0",
    "modelName":       f"{SYNO}.1.5.1.0",
    "serialNumber":    f"{SYNO}.1.5.2.0",
    "version":         f"{SYNO}.1.5.3.0",
    "upgradeAvailable": f"{SYNO}.1.5.4.0",
    "laLoad1":         "1.3.6.1.4.1.2021.10.1.3.1",
    "laLoad5":         "1.3.6.1.4.1.2021.10.1.3.2",
    "laLoad15":        "1.3.6.1.4.1.2021.10.1.3.3",
    "memTotalReal":    "1.3.6.1.4.1.2021.4.5.0",        # KB
}
DISK_COLS = {
    "id": 2, "model": 3, "type": 4, "status": 5, "temp": 6, "role": 7,
    "retry": 8, "bad_sector": 9, "identify_fail": 10, "remain_life": 11, "name": 12, "health": 13,
}
RAID_COLS = {"name": 2, "status": 3, "free": 4, "total": 5, "hotspare": 6}

DISK_STATUS = {1: "Normal", 2: "Initialized", 3: "Not Initialized",
               4: "System Partition Failed", 5: "Crashed"}
DISK_HEALTH = {1: "Normal", 2: "Warning", 3: "Critical", 4: "Failing"}
RAID_STATUS = {
    1: "Normal", 2: "Repairing", 3: "Migrating", 4: "Expanding", 5: "Deleting", 6: "Creating",
    7: "Syncing", 8: "Parity checking", 9: "Assembling", 10: "Canceling", 11: "Degraded",
    12: "Crashed", 13: "Data scrubbing", 14: "Deploying", 15: "Undeploying", 16: "Mount cache",
    17: "Unmount cache", 18: "Expanding (SHR, nedovršeno)", 19: "Converting SHR to pool",
    20: "Migrating SHR1 to SHR2", 21: "Unknown",
}
RAID_PROBLEM = {11, 12}
RAID_OK      = {1, 8, 13, 16, 17}            # normal + informativna stanja (scrub, parity check, cache)
UPGRADE      = {1: "dostupno", 2: "nema", 3: "provera u toku", 4: "nema konekcije", 5: "ostalo"}


class SynologyError(Exception):
    pass


async def _target(nas: dict):
    return await UdpTransportTarget.create(
        (str(nas["host"]), int(nas.get("port") or 161)),
        timeout=SNMP_TIMEOUT_SEC, retries=SNMP_RETRIES)


async def snmp_read(nas: dict) -> tuple[dict, dict, dict]:
    """-> (skalari, kolone diskova {naziv: {idx: v}}, kolone RAID-a)."""
    engine, auth = _get_engine(), _build_auth(nas)
    target = await _target(nas)
    names, oids = list(SCALARS), list(SCALARS.values())
    err_ind, err_status, _, var_binds = await get_cmd(
        engine, auth, target, ContextData(), *[ObjectType(ObjectIdentity(o)) for o in oids], lookupMib=False)
    if err_ind:
        raise SNMPError(str(err_ind))
    if err_status:
        raise SNMPError(f"{err_status.prettyPrint()} pri Synology GET")
    sc = {n: _val(vb[1]) for n, vb in zip(names, var_binds)}
    if sc.get("modelName") is None and sc.get("systemStatus") is None:
        raise SynologyError("Uređaj odgovara na SNMP, ali ne izlaže Synology MIB (1.3.6.1.4.1.6574) -- nije Synology?")
    disks, raids = {}, {}
    for key, col in DISK_COLS.items():
        try:
            disks[key] = {i: _val(v) for i, v in (await _walk_column(engine, target, auth, f"{SYNO}.2.1.1.{col}")).items()}
        except SNMPError:
            disks[key] = {}
    for key, col in RAID_COLS.items():
        try:
            raids[key] = {i: _val(v) for i, v in (await _walk_column(engine, target, auth, f"{SYNO}.3.1.1.{col}")).items()}
        except SNMPError:
            raids[key] = {}
    return sc, disks, raids


def _f(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def _status_ok(v) -> bool:
    return v in (None, 1)


def normalize(sc: dict, dk: dict, rd: dict) -> dict:
    pools = []
    for idx in sorted(rd.get("name", {})):
        name = str(rd["name"][idx])
        st = rd.get("status", {}).get(idx)
        total, free = rd.get("total", {}).get(idx), rd.get("free", {}).get(idx)
        is_volume = not name.lower().startswith("storage pool")
        health = "problem" if st in RAID_PROBLEM else "ok" if st in RAID_OK else "warning"
        size = int(total) if isinstance(total, int) and total > 0 else None
        used = size - int(free) if size and isinstance(free, int) else None
        hs = rd.get("hotspare", {}).get(idx)
        pools.append({
            "name": name, "kind": "volumen" if is_volume else "pool", "boot": False,
            "assigned": not is_volume,     # NAS_CONTRACT_V1
            "status": RAID_STATUS.get(st, f"Nepoznato ({st})"), "health": health,
            "layout": (f"{hs} hot spare" if hs else "") if not is_volume else "",
            "size": size, "allocated": used,
            # Storage Pool je ceo dodeljen volumenu -> popunjenost se ne racuna (odluka 7.12.2026)
            "capacity_pct": round(used * 100 / size, 1) if (is_volume and size and used is not None) else None,
            "scrub": None, "bad_vdevs": [],
        })

    disks = []
    for idx in sorted(dk.get("id", {})):
        g = lambda k: dk.get(k, {}).get(idx)
        st, hl, role = g("status"), g("health"), (g("role") or "")
        is_spare = str(role).lower() == "hotspare"
        status_txt = DISK_STATUS.get(st, f"Nepoznato ({st})") if st is not None else None
        health_txt = DISK_HEALTH.get(hl) if hl is not None else None
        if st in (4, 5) or hl == 4:
            health = "problem"
        elif hl in (2, 3) or (st not in (1, 2, None) and not (is_spare and st == 3)):
            health = "warning"
        else:
            health = "ok"
        txt = status_txt or "?"
        if health_txt and health_txt != "Normal":
            txt += f", health {health_txt}"
        life = g("remain_life")
        disks.append({
            "name": str(g("name") or g("id") or f"disk {idx}"), "model": (str(g("model")).strip() if g("model") else None),
            "serial": None, "size": None, "type": g("type"),
            "slot": None, "pool": None, "role": str(role) if role else None, "vdev": None,
            # bedz: hot spare / health kad nije Normal (npr. FAILING) / status diska
            "status": ("HOT SPARE" if (is_spare and st == 3)
                       else health_txt.upper() if (health_txt and health_txt != "Normal")
                       else (status_txt or "").upper() or None),
            "status_text": txt, "health": health,
            "read_errors": 0, "write_errors": 0, "checksum_errors": 0,
            "bad_sectors": g("bad_sector") or 0, "retries": g("retry") or 0,
            "error_text": f"loši sektori {g('bad_sector') or 0} · retry {g('retry') or 0}",
            "remain_life": life if isinstance(life, int) and life >= 0 else None,
            "temperature": _f(g("temp")) if g("temp") not in (None, 0) else None,
        })

    warnings = []
    for key, label in (("systemStatus", "sistem"), ("powerStatus", "napajanje"),
                       ("systemFanStatus", "sistemski ventilator"), ("cpuFanStatus", "CPU ventilator")):
        if not _status_ok(sc.get(key)):
            warnings.append(f"{label}: Failed")

    up = sc.get("upgradeAvailable")
    mem_kb = sc.get("memTotalReal")
    uptime_ticks = sc.get("hrSystemUptime")
    return {
        "identity": {
            "version": str(sc["version"]) if sc.get("version") else None,
            "hostname": str(sc["sysName"]) if sc.get("sysName") else None,
            "model": f"Synology {sc['modelName']}" if sc.get("modelName") else None,
            "cpu_model": None, "cores": None,
            "physmem": mem_kb * 1024 if isinstance(mem_kb, int) else None,
            "serial": str(sc["serialNumber"]) if sc.get("serialNumber") else None,
            "sys_temp": sc.get("temperature") if isinstance(sc.get("temperature"), int) else None,
            "update_available": up == 1,
            "update_text": UPGRADE.get(up),
        },
        "metrics": {
            "load1": _f(sc.get("laLoad1")), "load5": _f(sc.get("laLoad5")), "load15": _f(sc.get("laLoad15")),
            "uptime_sec": uptime_ticks // 100 if isinstance(uptime_ticks, int) else None,
        },
        "pools": pools, "disks": disks, "alerts": [], "warnings": warnings,
    }


async def fetch(nas: dict) -> dict:
    """Ugovor adaptera (vidi nas_poller.py)."""
    sc, dk, rd = await snmp_read(nas)
    return normalize(sc, dk, rd)

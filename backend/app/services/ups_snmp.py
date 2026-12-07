# app/services/ups_snmp.py
# SNMP ADAPTER za ups_poller.py (7.12.2026). Jedan izvor "snmp" za sve uredjaje
# koji izlazu RFC 1628 UPS-MIB (1.3.6.1.2.1.33); razlike u tumacenju su
# PROFILI koji se biraju automatski po sysObjectID:
#
#   rfc1628   -- prave SNMP kartice (Eaton, Riello/Borri NetMan, CyberPower...):
#                upsOutputSource (33.1.4.1) daje izvor napajanja, uz
#                upsBatteryStatus i tabelu alarma (33.1.6.2).
#   mikrotik  -- RouterOS sa UPS-om na USB/serijskom portu (sysObjectID
#                1.3.6.1.4.1.14988.*). Izmereno na RB750Gr3 / ROS 7.25.2:
#                upsOutputSource NE postoji, upsBatteryStatus ostaje 2 i na
#                bateriji, tabela alarma ostaje prazna -- jedini signal je
#                ulazni napon 0. Napon baterije i temperatura su 0 (nema podatka).
#
# Ako uredjaj u rfc1628 profilu nema upsOutputSource, koristi se ista
# rezervna logika kao za MikroTik (ulazni napon ispod praga = na bateriji).
#
# Engine i auth su ZAJEDNICKI sa snmp.py (singleton SnmpEngine, isti
# _build_auth) -- nema novog dispatchera, pa ni novog FD rizika. Kolone
# ups_devices.snmp_version/community_enc/v3_* imaju ista imena kao u
# network_devices upravo zbog toga.

import logging

from pyasn1.type import univ
from pysnmp.hlapi.v3arch.asyncio import (
    UdpTransportTarget, ContextData, ObjectType, ObjectIdentity, get_cmd,
)

from app.services.snmp import _get_engine, _build_auth, _walk_column, SNMPError

logger = logging.getLogger(__name__)

SNMP_TIMEOUT_SEC = 3
SNMP_RETRIES     = 1

# Rezervna logika: ulazni napon ispod ovoga = UPS je na bateriji (odluka 7.12.2026).
# Delimican pad napona pri kome UPS sam predje na bateriju (~160-170 V) ovako
# ostaje neprimecen -- RouterOS taj prelaz ne izlaze. Stelovati ako zatreba.
ON_BATTERY_INPUT_V = 100
# Isti prag kao za ViewPower (odluka 12.11.2026): na bateriji i <= 20 % -> prazna baterija.
LOW_BATTERY_PCT = 20

MIKROTIK_PREFIX = "1.3.6.1.4.1.14988."

SYS_DESCR  = "1.3.6.1.2.1.1.1.0"
SYS_OBJID  = "1.3.6.1.2.1.1.2.0"

# naziv -> OID (skalari i prvi red tabela ulaza/izlaza)
UPS_OIDS = {
    "upsIdentManufacturer":        "1.3.6.1.2.1.33.1.1.1.0",
    "upsIdentModel":               "1.3.6.1.2.1.33.1.1.2.0",
    "upsIdentUPSSoftwareVersion":  "1.3.6.1.2.1.33.1.1.3.0",
    "upsIdentAgentSoftwareVersion":"1.3.6.1.2.1.33.1.1.4.0",
    "upsBatteryStatus":            "1.3.6.1.2.1.33.1.2.1.0",
    "upsSecondsOnBattery":         "1.3.6.1.2.1.33.1.2.2.0",
    "upsEstimatedMinutesRemaining":"1.3.6.1.2.1.33.1.2.3.0",
    "upsEstimatedChargeRemaining": "1.3.6.1.2.1.33.1.2.4.0",
    "upsBatteryVoltage":           "1.3.6.1.2.1.33.1.2.5.0",   # 0.1 V
    "upsBatteryTemperature":       "1.3.6.1.2.1.33.1.2.7.0",
    "upsInputFrequency":           "1.3.6.1.2.1.33.1.3.3.1.2.1",  # 0.1 Hz
    "upsInputVoltage":             "1.3.6.1.2.1.33.1.3.3.1.3.1",
    "upsOutputSource":             "1.3.6.1.2.1.33.1.4.1.0",
    "upsOutputVoltage":            "1.3.6.1.2.1.33.1.4.4.1.2.1",
    "upsOutputPercentLoad":        "1.3.6.1.2.1.33.1.4.4.1.5.1",
    "upsAlarmsPresent":            "1.3.6.1.2.1.33.1.6.1.0",
}
ALARM_DESCR_COL  = "1.3.6.1.2.1.33.1.6.2.1.2"
WELL_KNOWN_ALARM = "1.3.6.1.2.1.33.1.6.3."

BATTERY_STATUS = {1: "nepoznato", 2: "normalna", 3: "slaba", 4: "ispraznjena"}
OUTPUT_SOURCE  = {1: "other", 2: "none", 3: "normal", 4: "bypass", 5: "battery", 6: "booster", 7: "reducer"}
# upsWellKnownAlarms (33.1.6.3.N)
ALARMS = {
    1: "Baterija neispravna", 2: "Na bateriji", 3: "Slaba baterija", 4: "Baterija ispraznjena",
    5: "Temperatura van opsega", 6: "Problem na ulazu", 7: "Problem na izlazu",
    8: "Preopterecenje", 9: "Bypass rezim", 10: "Bypass van opsega", 11: "Izlaz iskljucen",
    12: "UPS iskljucen", 13: "Punjac neispravan", 14: "UPS izlaz iskljucen",
    15: "UPS sistem iskljucen", 16: "Ventilator neispravan", 17: "Osigurac pregoreo",
    18: "Opsti kvar", 19: "Dijagnostika neuspesna", 20: "Komunikacija izgubljena",
    21: "Ceka se napajanje", 22: "Gasenje u toku", 23: "Gasenje uskoro", 24: "Test u toku",
}
# alarmi koji NE odredjuju status sami (obradjeni posebno ili informativni)
_ALARMS_HANDLED = {1, 2, 3, 4, 9, 24}


def _val(v):
    """pysnmp vrednost -> int / str / None (noSuchObject, noSuchInstance, endOfMibView)."""
    if v is None or type(v).__name__ in ("NoSuchObject", "NoSuchInstance", "EndOfMibView", "Null"):
        return None
    if isinstance(v, univ.Integer):   # Integer32, Gauge32, Counter32, TimeTicks...
        return int(v)
    s = v.prettyPrint() if hasattr(v, "prettyPrint") else str(v)
    s = s.strip()
    return s or None


def _num(v) -> float | None:
    return float(v) if isinstance(v, int) else None


def _nz(v) -> float | None:
    """0 = uredjaj ne daje podatak (MikroTik: napon baterije, temperatura)."""
    n = _num(v)
    return n if n else None


async def snmp_read(ups: dict) -> tuple[dict, list[int], str | None, str | None]:
    """Jedan GET svih skalara (+ walk tabele alarma samo ako ih ima).
    Vraca (vrednosti po nazivu, lista N iz upsWellKnownAlarms, sysObjectID, sysDescr)."""
    engine = _get_engine()
    auth = _build_auth(ups)
    target = await UdpTransportTarget.create(
        (str(ups["host"]), int(ups.get("port") or 161)),
        timeout=SNMP_TIMEOUT_SEC, retries=SNMP_RETRIES,
    )
    names = ["sysDescr", "sysObjectID"] + list(UPS_OIDS)
    oids = [SYS_DESCR, SYS_OBJID] + list(UPS_OIDS.values())
    err_ind, err_status, err_idx, var_binds = await get_cmd(
        engine, auth, target, ContextData(),
        *[ObjectType(ObjectIdentity(o)) for o in oids],
        lookupMib=False,
    )
    if err_ind:
        raise SNMPError(str(err_ind))
    if err_status:
        raise SNMPError(f"{err_status.prettyPrint()} pri UPS GET")
    vals = {n: _val(vb[1]) for n, vb in zip(names, var_binds)}

    oid = vals.pop("sysObjectID", None)
    sys_oid = str(oid) if isinstance(oid, str) and oid.startswith("1.") else None
    sys_descr = vals.pop("sysDescr", None)

    if all(vals.get(n) is None for n in UPS_OIDS):
        raise SNMPError("Uredjaj odgovara na SNMP, ali ne izlaze UPS-MIB (1.3.6.1.2.1.33)")

    alarms: list[int] = []
    if isinstance(vals.get("upsAlarmsPresent"), int) and vals["upsAlarmsPresent"] > 0:
        try:
            col = await _walk_column(engine, target, auth, ALARM_DESCR_COL)
            for v in col.values():
                s = str(_val(v) or "")
                if s.startswith(WELL_KNOWN_ALARM):
                    try:
                        alarms.append(int(s[len(WELL_KNOWN_ALARM):].split(".")[0]))
                    except ValueError:
                        pass
        except SNMPError as e:
            logger.warning(f"UPS SNMP {ups.get('name', ups['host'])}: tabela alarma nedostupna: {e}")
    return vals, sorted(set(alarms)), sys_oid, sys_descr


def detect_profile(sys_oid: str | None) -> str:
    return "mikrotik" if sys_oid and sys_oid.startswith(MIKROTIK_PREFIX) else "rfc1628"


def derive_status(v: dict, alarms: list[int], profile: str) -> tuple[str, bool, str | None, str]:
    """-> (status, replace_battery, razlog, status_raw u NUT stilu)."""
    src      = v.get("upsOutputSource") if profile != "mikrotik" else None
    bat      = v.get("upsBatteryStatus")
    charge   = _num(v.get("upsEstimatedChargeRemaining"))
    in_v     = _num(v.get("upsInputVoltage"))
    al       = set(alarms)

    tokens: list[str] = []
    bypass = False
    odd_src = None
    if isinstance(src, int):
        on_batt = src == 5
        bypass  = src == 4
        if src == 6: tokens.append("BOOST")
        if src == 7: tokens.append("TRIM")
        if src in (1, 2): odd_src = OUTPUT_SOURCE[src]
    else:
        # rezervna logika (MikroTik ili kartica bez upsOutputSource)
        on_batt = in_v is not None and in_v < ON_BATTERY_INPUT_V
    if 2 in al:
        on_batt = True
    if 9 in al:
        bypass = True

    low_flag = bat in (3, 4) or bool(al & {3, 4})
    low = low_flag or (on_batt and charge is not None and charge <= LOW_BATTERY_PCT)
    replace = 1 in al

    if on_batt:
        tokens.insert(0, "OB")
        status, reason = ("low_battery", "PRAZNA BATERIJA") if low else ("on_battery", "Na bateriji")
    else:
        tokens.insert(0, "OL")
        if bypass:
            status, reason = "warning", "Bypass rezim"
        elif odd_src:
            status, reason = "warning", f"Izvor izlaza: {odd_src}"
        elif low_flag:
            status, reason = "warning", f"Baterija: {BATTERY_STATUS.get(bat, 'slaba')}"
        else:
            status, reason = "online", None
    if low:
        tokens.append("LB")
    if bypass:
        tokens.append("BYPASS")
    if replace:
        tokens.append("RB")
    if 8 in al:
        tokens.append("OVER")

    extra = (["Zameni bateriju"] if replace else []) + \
            [ALARMS.get(a, f"Alarm {a}") for a in sorted(al - _ALARMS_HANDLED)]
    if extra:
        if status == "online":
            status, reason = "warning", ", ".join(extra)
        else:
            reason = f"{reason} | {', '.join(extra)}"
    return status, replace, reason, " ".join(tokens)


def _raw_vars(v: dict, alarms: list[int], profile: str, sys_oid, sys_descr) -> dict[str, str]:
    out = {"snmp.profile": profile}
    if sys_descr:
        out["snmp.sysDescr"] = str(sys_descr)
    if sys_oid:
        out["snmp.sysObjectID"] = sys_oid
    for k, val in v.items():
        if val is None:
            continue
        if k == "upsBatteryStatus" and isinstance(val, int):
            out[k] = f"{val} ({BATTERY_STATUS.get(val, '?')})"
        elif k == "upsOutputSource" and isinstance(val, int):
            out[k] = f"{val} ({OUTPUT_SOURCE.get(val, '?')})"
        else:
            out[k] = str(val)
    if alarms:
        out["upsAlarms"] = ", ".join(ALARMS.get(a, str(a)) for a in alarms)
    return out


def _normalize(v: dict, alarms: list[int], sys_oid, sys_descr) -> dict:
    profile = detect_profile(sys_oid)
    # MT_ZERO_SAMPLE (7.12.2026): RouterOS u trenutku prelaska na bateriju
    # (izmereno: hEX, ROS 7.25.2) na jedan poll izgubi USB ocitavanje i vrati
    # SVE nule -- baterija, autonomija, izlazni napon. Izlaz 0 dok ruter radi
    # sa tog izlaza nije moguc, pa je uzorak nevazeci: izuzetak -> offline
    # debounce u ups_poller-u (jedan uzorak se ignorise, bez mejla i metrike;
    # ako nule potraju -- npr. UPS iskljucen iz USB-a -- UPS postaje Offline).
    if profile == "mikrotik" and all(
            not v.get(k) for k in ("upsEstimatedChargeRemaining",
                                   "upsEstimatedMinutesRemaining", "upsOutputVoltage")):
        raise SNMPError("MikroTik vraca sve nule za UPS (prelazno stanje ili UPS nije povezan)")
    status, replace, reason, status_raw = derive_status(v, alarms, profile)
    minutes = v.get("upsEstimatedMinutesRemaining")
    bat_v = _nz(v.get("upsBatteryVoltage"))
    freq = _nz(v.get("upsInputFrequency"))
    mfr = v.get("upsIdentManufacturer")
    return {
        "status": status,
        "replace_battery": replace,
        "reason": reason,
        "status_raw": status_raw,
        "profile": profile,
        "metrics": {
            "battery_charge":      _num(v.get("upsEstimatedChargeRemaining")),
            "battery_runtime_sec": minutes * 60 if isinstance(minutes, int) else None,
            "battery_voltage":     round(bat_v / 10, 2) if bat_v else None,
            "load_percent":        _num(v.get("upsOutputPercentLoad")),
            "input_voltage":       _num(v.get("upsInputVoltage")),   # 0 je stvaran podatak (nema struje)
            "output_voltage":      _num(v.get("upsOutputVoltage")),
            "input_frequency":     round(freq / 10, 2) if freq else None,
            "temperature":         _nz(v.get("upsBatteryTemperature")),
        },
        "identity": {
            "manufacturer": str(mfr) if mfr is not None else ("MikroTik (USB/serijski UPS)" if profile == "mikrotik" else None),
            "model":        str(v["upsIdentModel"]) if v.get("upsIdentModel") is not None else None,
            "firmware":     str(v["upsIdentUPSSoftwareVersion"]) if v.get("upsIdentUPSSoftwareVersion") is not None else None,
            "ups_type":     None,
        },
        "raw_vars": _raw_vars(v, alarms, profile, sys_oid, sys_descr),
    }


async def fetch(ups: dict) -> dict:
    """Ugovor adaptera (vidi ups_poller.py)."""
    v, alarms, sys_oid, sys_descr = await snmp_read(ups)
    return _normalize(v, alarms, sys_oid, sys_descr)

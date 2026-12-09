# app/services/truenas.py
# TrueNAS ADAPTER za nas_poller.py (7.12.2026). REST API /api/v2.0 sa API
# kljucem (Bearer) -- bez SSH-a. Potvrdjeno na TrueNAS-12.0-U8 (CORE);
# isti API postoji na CORE 13 i SCALE (do verzija gde je REST ukinut).
#
# Ovde je samo citanje i normalizacija. Pragovi, status, debounce, upis,
# audit i mejlovi su u nas_poller.py -- isti ugovor kao UPS adapteri:
#     async def fetch(nas: dict) -> dict
# vraca:
#     {"identity": {...}, "metrics": {...}, "pools": [...], "disks": [...],
#      "alerts": [...], "raw": {...}}
# a na gresku dize izuzetak -> offline (uz debounce).
#
# Napomene sa 12.0-U8:
#   - disk.pool je prazan -- disk se vezuje za pool preko zfs_guid iz topologije
#   - pool nema size/allocated na vrhu -- zbir stats iz data/special/dedup vdev-ova
#     je SIROV (RAIDZ paritet uracunat), pa se za prikaz i prag koristi root dataset
#     pool-a: velicina = used + available, zauzeto = used (TN_USABLE_V1, kao TrueNAS GUI);
#     sirov zbir ostaje samo kao rezerva (boot pool, neuspesan dataset poziv)
#   - disk/temperatures trazi {"names": [...]}
#   - boot pool nije u GET /pool -- cita se iz GET /boot/get_state

import asyncio
import logging

import httpx

from app.services.crypto import decrypt

logger = logging.getLogger(__name__)

TN_TIMEOUT_SEC = 15
ALERT_LEVELS = ("WARNING", "ERROR", "CRITICAL", "ALERT", "EMERGENCY")
# leaf / vdev stanja koja znace problem sa pool-om (ne racuna se spare AVAIL/INUSE)
BAD_VDEV = {"DEGRADED", "FAULTED", "OFFLINE", "UNAVAIL", "REMOVED"}


class TrueNASError(Exception):
    pass


class _Api:
    def __init__(self, nas: dict, api_key: str | None = None):
        scheme = nas.get("scheme") or "https"
        port = int(nas.get("port") or (443 if scheme == "https" else 80))
        default = (scheme == "https" and port == 443) or (scheme == "http" and port == 80)
        self.base = f"{scheme}://{nas['host']}{'' if default else f':{port}'}/api/v2.0/"
        key = api_key
        if key is None and nas.get("api_key_enc"):
            try:
                key = decrypt(nas["api_key_enc"])
            except Exception:
                raise TrueNASError("Sačuvani API ključ ne može da se dešifruje (promenjen ENCRYPTION_KEY?) -- unesi ključ ponovo")
        if not key:
            raise TrueNASError("API kljuc nije podesen")
        self.headers = {"Authorization": f"Bearer {key}"}
        self.verify = bool(nas.get("verify_tls"))

    async def __aenter__(self):
        self.client = httpx.AsyncClient(timeout=TN_TIMEOUT_SEC, verify=self.verify, headers=self.headers)
        return self

    async def __aexit__(self, *exc):
        await self.client.aclose()   # konekcije se uvek zatvaraju (lekcija FD leak)

    async def call(self, method: str, path: str, body=None):
        try:
            r = await self.client.request(method, self.base + path, json=body)
        except httpx.TimeoutException:
            raise TrueNASError(f"Timeout ({TN_TIMEOUT_SEC}s) na {path}")
        except httpx.HTTPError as e:
            raise TrueNASError(f"Konekcija neuspesna: {e}")
        if r.status_code == 401:
            raise TrueNASError("API kljuc odbijen (401)")
        if r.status_code != 200:
            raise TrueNASError(f"HTTP {r.status_code} na {path}: {r.text[:150]}")
        try:
            return r.json()
        except ValueError:
            raise TrueNASError(f"Odgovor na {path} nije JSON")


def _date(v):
    """{"$date": ms} -> ISO string (UTC) ili None."""
    if isinstance(v, dict) and isinstance(v.get("$date"), (int, float)):
        from datetime import datetime, timezone
        return datetime.fromtimestamp(v["$date"] / 1000, tz=timezone.utc).isoformat()
    return None


def _stats(node: dict) -> dict:
    return node.get("stats") or {}


def _disk_from_path(path: str | None) -> str | None:
    """TN_BOOT_V1: /dev/ada4p2 -> ada4 (boot pool na 12.0 nema polje 'disk').
    gptid/uuid putanje se ne mogu prevesti -- tada None (vezuje se preko guid-a)."""
    if not path or "/gptid/" in path or "/by-" in path:
        return None
    import re
    # FreeBSD: ada4p2, da1p2, nvd0p1 | Linux (SCALE): sda3, vdb1, nvme0n1p3
    m = re.match(r"^(?:/dev/)?(nvme\d+n\d+|[sv]d[a-z]+|[a-z]+\d+)(?:p\d+|s\d+[a-h]?|\d+)?$", path)
    return m.group(1) if m else None


def _walk_leaves(node: dict, group: str, vdev_label: str, out: list):
    """Rekurzivno skuplja DISK listove (mirror/raidz -> diskovi).
    TN_BOOT_V1: tip moze biti i malim slovima ('disk' u boot/get_state na 12.0)."""
    if (node.get("type") or "").upper() == "DISK":
        st = _stats(node)
        out.append({
            "guid": str(node.get("guid") or ""), "disk": node.get("disk") or _disk_from_path(node.get("path")),
            "status": node.get("status"), "group": group, "vdev": vdev_label,
            "read_errors": int(st.get("read_errors") or 0),
            "write_errors": int(st.get("write_errors") or 0),
            "checksum_errors": int(st.get("checksum_errors") or 0),
        })
        return
    for ch in node.get("children") or []:
        _walk_leaves(ch, group, vdev_label, out)


def _layout(data_vdevs: list) -> str:
    if not data_vdevs:
        return ""
    if all((v.get("type") or "").upper() == "DISK" for v in data_vdevs):
        return f"STRIPE ({len(data_vdevs)})"
    kinds = {}
    for v in data_vdevs:
        k = f"{(v.get('type') or '?').upper()} ({len(v.get('children') or [])})"
        kinds[k] = kinds.get(k, 0) + 1
    return ", ".join(f"{n} × {k}" if n > 1 else k for k, n in kinds.items())


def _prop(p: dict, name: str):
    """TN_BOOT_V1: zpool svojstvo iz 'properties' ({"parsed": ...}) -- boot pool na 12.0."""
    v = (p.get("properties") or {}).get(name)
    v = v.get("parsed") if isinstance(v, dict) else v
    try:
        return int(v)
    except (TypeError, ValueError):
        return None


def _usable(ds) -> tuple[int, int] | None:
    """TN_USABLE_V1: (used, available) iz root dataset-a pool-a ili None."""
    if not isinstance(ds, dict):
        return None
    vals = []
    for k in ("used", "available"):
        v = ds.get(k)
        v = v.get("parsed") if isinstance(v, dict) else v
        try:
            vals.append(int(v))
        except (TypeError, ValueError):
            return None
    return (vals[0], vals[1]) if vals[0] + vals[1] > 0 else None


def _parse_pool(p: dict, boot: bool = False, usable: tuple | None = None) -> tuple[dict, list]:
    # TN_BOOT_V1: boot/get_state na 12.0 ima topologiju pod 'groups'
    topo = p.get("topology") or p.get("groups") or {}
    leaves: list = []
    bad_vdevs = []
    size = alloc = 0
    for group in ("data", "log", "cache", "spare", "special", "dedup"):
        for v in topo.get(group) or []:
            label = (v.get("type") or "?").upper()
            if group in ("data", "special", "dedup"):
                st = _stats(v)
                size += int(st.get("size") or 0)
                alloc += int(st.get("allocated") or 0)
            if label != "DISK" and (v.get("status") or "").upper() in BAD_VDEV:
                bad_vdevs.append(f"{label} {v.get('status')}")
            _walk_leaves(v, group, label, leaves)
    if p.get("size"):                       # novije verzije imaju zbir na vrhu
        size, alloc = int(p["size"]), int(p.get("allocated") or alloc)
    elif _prop(p, "size"):                  # TN_BOOT_V1: properties (boot pool na 12.0)
        size, alloc = _prop(p, "size"), _prop(p, "allocated") or alloc
    if usable:                              # TN_USABLE_V1: upotrebljiv prostor (kao GUI)
        alloc, size = usable[0], usable[0] + usable[1]
    scan = p.get("scan") or {}
    pool = {
        "name": p.get("name"), "boot": boot,
        "status": p.get("status"), "healthy": p.get("healthy"),
        "status_detail": p.get("status_detail"),
        "layout": _layout(topo.get("data") or []),
        "size": size or None, "allocated": alloc if size else None,
        "capacity_pct": round(alloc * 100 / size, 1) if size else None,
        "scrub": {
            "function": scan.get("function"), "state": scan.get("state"),
            "end": _date(scan.get("end_time")), "errors": int(scan.get("errors") or 0),
        } if scan else None,
        "bad_vdevs": bad_vdevs,
    }
    for lf in leaves:
        lf["pool"] = pool["name"]
    return pool, leaves


async def fetch(nas: dict, api_key: str | None = None) -> dict:
    """Ugovor adaptera (vidi nas_poller.py). api_key se prosledjuje samo iz
    test-connection (forma pre cuvanja); inace se cita enkriptovan iz baze."""
    async with _Api(nas, api_key) as api:
        info, pools_raw, disks_raw, alerts_raw = await asyncio.gather(
            api.call("GET", "system/info"),
            api.call("GET", "pool"),
            api.call("GET", "disk"),
            api.call("GET", "alert/list"),
        )
        # TN_USABLE_V1: root dataset svakog pool-a (used/available); greska -> sirov zbir
        async def _root_ds(name):
            try:
                return await api.call("GET", f"pool/dataset/id/{name}")
            except TrueNASError as e:
                logger.warning(f"TrueNAS {nas.get('name')}: dataset {name} nedostupan, sirova popunjenost: {e}")
                return None
        pnames = [p.get("name") for p in (pools_raw or []) if p.get("name")]
        root_ds = dict(zip(pnames, await asyncio.gather(*(_root_ds(n) for n in pnames))))
        boot_raw = None
        try:
            boot_raw = await api.call("GET", "boot/get_state")
        except TrueNASError as e:
            logger.debug(f"TrueNAS {nas.get('name')}: boot pool nedostupan: {e}")
        names = [d.get("name") for d in (disks_raw or []) if d.get("name")]
        temps = {}
        if names:
            try:
                t = await api.call("POST", "disk/temperatures", {"names": names})
                temps = t if isinstance(t, dict) else {}
            except TrueNASError as e:
                logger.warning(f"TrueNAS {nas.get('name')}: temperature diskova nedostupne: {e}")

    pools, leaves = [], []
    for p in pools_raw or []:
        pl, lv = _parse_pool(p, usable=_usable(root_ds.get(p.get("name"))))
        pools.append(pl); leaves.extend(lv)
    if isinstance(boot_raw, dict) and boot_raw.get("name"):
        pl, lv = _parse_pool(boot_raw, boot=True)
        pools.append(pl); leaves.extend(lv)

    by_guid = {lf["guid"]: lf for lf in leaves if lf["guid"]}
    by_name = {lf["disk"]: lf for lf in leaves if lf.get("disk")}
    disks = []
    for d in sorted(disks_raw or [], key=lambda x: (x.get("subsystem") or "", x.get("number") or 0)):
        lf = by_guid.get(str(d.get("zfs_guid") or "")) or by_name.get(d.get("name")) or {}
        temp = temps.get(d.get("name"))
        enc = d.get("enclosure") or {}
        disks.append({
            "name": d.get("name"), "model": (d.get("model") or "").strip() or None,
            "serial": (d.get("serial") or "").strip() or None,
            "size": d.get("size"), "type": d.get("type"),
            "slot": enc.get("slot") if isinstance(enc, dict) else None,
            "pool": lf.get("pool"), "vdev": lf.get("vdev"), "group": lf.get("group"),
            "status": lf.get("status"),
            "read_errors": lf.get("read_errors", 0), "write_errors": lf.get("write_errors", 0),
            "checksum_errors": lf.get("checksum_errors", 0),
            "temperature": float(temp) if isinstance(temp, (int, float)) else None,
        })

    alerts = []
    for a in alerts_raw or []:
        lvl = (a.get("level") or "").upper()
        if lvl not in ALERT_LEVELS:
            continue                               # INFO (uspesne replikacije...) se ignorisu
        alerts.append({
            "id": a.get("uuid") or a.get("id"), "level": lvl, "klass": a.get("klass"),
            "text": (a.get("formatted") or a.get("text") or "").strip()[:500],
            "dismissed": bool(a.get("dismissed")), "one_shot": bool(a.get("one_shot")),
            "at": _date(a.get("datetime")),
        })

    load = info.get("loadavg") or []
    product = " ".join(x for x in (info.get("system_manufacturer"), info.get("system_product"))
                       if x and x != "Default string")
    return {
        "identity": {
            "version": info.get("version"), "hostname": info.get("hostname"),
            "model": product or None, "cpu_model": info.get("model"), "cores": info.get("cores"),
            "physmem": info.get("physmem"), "ecc_memory": info.get("ecc_memory"),
            "serial": info.get("system_serial") if info.get("system_serial") != "Default string" else None,
        },
        "metrics": {
            "load1": float(load[0]) if len(load) > 0 else None,
            "load5": float(load[1]) if len(load) > 1 else None,
            "load15": float(load[2]) if len(load) > 2 else None,
            "uptime_sec": int(info.get("uptime_seconds") or 0) or None,
        },
        "pools": pools,
        "disks": disks,
        "alerts": alerts,
    }

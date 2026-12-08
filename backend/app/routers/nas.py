# app/routers/nas.py
# NAS uredjaji -- sopstvena kategorija (NAS_V1, 7.12.2026). Obrazac preslikan
# iz ups.py; dozvola perm_nas_manage. Prvi izvor: TrueNAS (REST API kljuc).
from fastapi import APIRouter, HTTPException, Depends, Request
from pydantic import BaseModel, field_validator
from app.database import fetch, fetchrow
from app.services.auth import get_current_user, check_tenant_perm
from app.services.crypto import encrypt
from app.services.audit import log_event
from app.services.bgtasks import create_bg_task

router = APIRouter(prefix="/api/tenants", tags=["nas"])

SOURCES = ("truenas", "synology", "qnap")   # NAS_SYNO_V1, NAS_QNAP_V1


def _n(v): return None if v == "" else v
def _ip(req: Request) -> str | None: return req.client.host if req.client else None


class NasIn(BaseModel):
    name: str
    host: str
    source: str = "truenas"
    description: str | None = None
    location: str | None = None
    scheme: str = "https"
    port: int = 443
    verifyTls: bool = False
    apiKey: str | None = None          # prazno pri izmeni = zadrzi stari
    pollIntervalSec: int = 60
    warnPoolPct: int | None = None     # None = globalni prag, 0 = ne prati
    warnDiskTempC: int | None = None
    emailAlerts: bool = True
    rawRetentionHours: int = 72
    rollupBucketMinutes: int = 60
    rollupRetentionDays: int = 365
    # SNMP (Synology) -- ista polja kao kod mreznih uredjaja; prazne tajne pri izmeni = zadrzi stare
    snmpVersion: str = "v2c"
    community: str | None = None
    v3Username: str | None = None
    v3SecurityLevel: str | None = None
    v3AuthProtocol: str | None = None
    v3AuthPassword: str | None = None
    v3PrivProtocol: str | None = None
    v3PrivPassword: str | None = None

    @field_validator("snmpVersion")
    @classmethod
    def check_snmp_version(cls, v):
        if v not in ("v2c", "v3"):
            raise ValueError("snmpVersion mora biti v2c ili v3")
        return v

    @field_validator("name", "host")
    @classmethod
    def not_empty(cls, v):
        if not v or not v.strip():
            raise ValueError("Polje je obavezno")
        return v.strip()

    @field_validator("source")
    @classmethod
    def check_source(cls, v):
        if v not in SOURCES:
            raise ValueError(f"Izvor mora biti jedan od: {', '.join(SOURCES)}")
        return v

    @field_validator("scheme")
    @classmethod
    def check_scheme(cls, v):
        if v not in ("http", "https"):
            raise ValueError("Šema mora biti http ili https")
        return v

    @field_validator("port")
    @classmethod
    def check_port(cls, v):
        if not 1 <= v <= 65535:
            raise ValueError("Port mora biti 1-65535")
        return v

    @field_validator("pollIntervalSec")
    @classmethod
    def check_interval(cls, v):
        if v < 15:
            raise ValueError("Minimalni interval osvežavanja je 15 sekundi")
        return v

    @field_validator("warnPoolPct")
    @classmethod
    def check_pool_pct(cls, v):
        if v is not None and not 0 <= v <= 100:
            raise ValueError("Prag popunjenosti mora biti 0-100 %")
        return v

    @field_validator("warnDiskTempC")
    @classmethod
    def check_temp(cls, v):
        if v is not None and not 0 <= v <= 100:
            raise ValueError("Prag temperature mora biti 0-100 °C")
        return v


class NasTestIn(BaseModel):
    host: str
    source: str = "truenas"
    scheme: str = "https"
    port: int = 443
    verifyTls: bool = False
    apiKey: str | None = None
    nasId: str | None = None           # izmena: prazne tajne -> uzimaju se sacuvane
    snmpVersion: str = "v2c"
    community: str | None = None
    v3Username: str | None = None
    v3SecurityLevel: str | None = None
    v3AuthProtocol: str | None = None
    v3AuthPassword: str | None = None
    v3PrivProtocol: str | None = None
    v3PrivPassword: str | None = None


def _snmp_cols(b) -> tuple:
    """SNMP kolone ($ redosled kao u INSERT/UPDATE); tajne enkriptovane ili None."""
    return (
        b.snmpVersion,
        encrypt(b.community) if b.community else None,
        _n(b.v3Username), _n(b.v3SecurityLevel), _n(b.v3AuthProtocol),
        encrypt(b.v3AuthPassword) if b.v3AuthPassword else None,
        _n(b.v3PrivProtocol),
        encrypt(b.v3PrivPassword) if b.v3PrivPassword else None,
    )
_SNMP_KEYS = ("snmp_version", "community_enc", "v3_username", "v3_security_level",
              "v3_auth_protocol", "v3_auth_password_enc", "v3_priv_protocol", "v3_priv_password_enc")
_SECRET_KEYS = ("api_key_enc", "community_enc", "v3_auth_password_enc", "v3_priv_password_enc")


_LIST_SELECT = """
    SELECT n.id, n.name, n.description, n.location, n.source, n.host, n.port, n.scheme,
           n.verify_tls, (n.api_key_enc IS NOT NULL) AS has_api_key,
           n.poll_interval_sec, n.warn_pool_pct, n.warn_disk_temp_c, n.email_alerts,
           n.raw_retention_hours, n.rollup_bucket_minutes, n.rollup_retention_days,
           n.status, n.pool_alarm, n.version, n.hostname, n.model, n.cpu_model, n.cores,
           n.physmem, n.uptime_sec, n.load1, n.max_disk_temp,
           n.pools, n.disks, n.alerts, n.info, n.last_seen_at, n.last_error, n.created_at,
           n.snmp_version, (n.community_enc IS NOT NULL) AS has_community,
           n.v3_username, n.v3_security_level, n.v3_auth_protocol, n.v3_priv_protocol
    FROM nas_devices n
"""


def _row(r) -> dict:
    import json
    d = dict(r)
    for k in ("pools", "disks", "alerts", "info"):
        if isinstance(d.get(k), str):
            d[k] = json.loads(d[k])
    return d


@router.get("/{tid}/nas")
async def list_nas(tid: str, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    from app.config import get_settings
    cfg = get_settings()
    rows = await fetch(_LIST_SELECT + " WHERE n.tenant_id=$1 AND n.active=true ORDER BY n.name", tid)
    return {"devices": [_row(r) for r in rows],
            "defaults": {"warnPoolPct": cfg.nas_warn_pool_pct, "warnDiskTempC": cfg.nas_warn_disk_temp_c}}


@router.post("/{tid}/nas/test-connection")
async def test_nas_connection(tid: str, body: NasTestIn, user=Depends(get_current_user)):
    """Proba konekcije PRE cuvanja -- podaci iz forme."""
    await check_tenant_perm(tid, user, "perm_nas_manage")
    nas = {"name": body.host, "host": body.host.strip(), "port": body.port,
           "scheme": body.scheme, "verify_tls": body.verifyTls,
           **dict(zip(_SNMP_KEYS, _snmp_cols(body)))}
    key = _n(body.apiKey)
    if body.nasId:
        old = await fetchrow("SELECT api_key_enc, community_enc, v3_auth_password_enc, v3_priv_password_enc "
                             "FROM nas_devices WHERE id=$1 AND tenant_id=$2 AND active=true", body.nasId, tid)
        if old:
            for k in _SECRET_KEYS:
                nas[k] = nas.get(k) or old[k]
    try:
        if body.source == "synology":
            from app.services.synology import fetch as syno_fetch
            r = await syno_fetch(nas)
        elif body.source == "qnap":   # NAS_QNAP_V1
            from app.services.qnap import fetch as qnap_fetch
            r = await qnap_fetch(nas)
        else:
            from app.services.truenas import fetch as tn_fetch
            r = await tn_fetch(nas, api_key=key)
    except Exception as e:
        raise HTTPException(502, str(e) or type(e).__name__)
    return {
        "ok": True, "version": r["identity"].get("version"), "hostname": r["identity"].get("hostname"),
        "model": r["identity"].get("model"),
        "pools": [{"name": p["name"], "status": p["status"]} for p in r["pools"]],
        "diskCount": len(r["disks"]),
    }


@router.get("/{tid}/nas/{nid}/history")
async def nas_history(tid: str, nid: str, hours: int = 24, user=Depends(get_current_user)):
    """Istorija popunjenosti pool-ova i temperature (raw + rollup), za grafikon."""
    await check_tenant_perm(tid, user)
    hours = max(1, min(hours, 24 * 365))
    ok = await fetchrow("SELECT 1 FROM nas_devices WHERE id=$1 AND tenant_id=$2 AND active=true", nid, tid)
    if not ok:
        raise HTTPException(404, "NAS nije pronadjen")
    pools = await fetch(
        """SELECT pool_name, collected_at AS t, capacity_pct AS cap FROM nas_pool_metrics
           WHERE nas_id=$1 AND collected_at > NOW() - make_interval(hours => $2)
           UNION ALL
           SELECT pool_name, bucket_start, cap_avg FROM nas_pool_metrics_rollup
           WHERE nas_id=$1 AND bucket_start > NOW() - make_interval(hours => $2)
           ORDER BY 2""", nid, hours)
    temps = await fetch(
        """SELECT collected_at AS t, max_disk_temp AS temp, load1, cpu_temp, sys_temp FROM nas_metrics
           WHERE nas_id=$1 AND collected_at > NOW() - make_interval(hours => $2)
           UNION ALL
           SELECT bucket_start, temp_max, load_avg, cpu_temp_max, sys_temp_max FROM nas_metrics_rollup
           WHERE nas_id=$1 AND bucket_start > NOW() - make_interval(hours => $2)
           ORDER BY 1""", nid, hours)
    return {"pools": [dict(r) for r in pools], "system": [dict(r) for r in temps]}


def _vals(b: NasIn) -> tuple:
    return (b.name, _n(b.description), _n(b.location), b.source, b.host, b.port, b.scheme,
            b.verifyTls, encrypt(b.apiKey) if b.apiKey else None, b.pollIntervalSec,
            b.warnPoolPct, b.warnDiskTempC, b.emailAlerts,
            b.rawRetentionHours, b.rollupBucketMinutes, b.rollupRetentionDays, *_snmp_cols(b))


@router.post("/{tid}/nas", status_code=201)
async def create_nas(tid: str, req: Request, body: NasIn, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, "perm_nas_manage")
    if body.source == "truenas" and not body.apiKey:
        raise HTTPException(400, "API ključ je obavezan")
    row = await fetchrow(
        """INSERT INTO nas_devices
             (name, description, location, source, host, port, scheme, verify_tls, api_key_enc,
              poll_interval_sec, warn_pool_pct, warn_disk_temp_c, email_alerts,
              raw_retention_hours, rollup_bucket_minutes, rollup_retention_days,
              snmp_version, community_enc, v3_username, v3_security_level, v3_auth_protocol,
              v3_auth_password_enc, v3_priv_protocol, v3_priv_password_enc, tenant_id, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,
                   $17,$18,$19,$20,$21,$22,$23,$24,$25,$26)
           RETURNING id, name, host, status, created_at""",
        *_vals(body), tid, user["id"])
    await log_event("nas.create", user_id=user["id"], username=user.get("username"),
                    tenant_id=tid, ip_address=_ip(req), resource_type="nas",
                    resource_id=str(row["id"]), details={"name": body.name, "host": body.host})
    from app.services.nas_poller import poll_nas_single
    create_bg_task(poll_nas_single(str(row["id"])))
    return dict(row)


@router.put("/{tid}/nas/{nid}")
async def update_nas(tid: str, nid: str, req: Request, body: NasIn, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, "perm_nas_manage")
    row = await fetchrow(
        """UPDATE nas_devices SET
             name=$1, description=$2, location=$3, source=$4, host=$5, port=$6, scheme=$7,
             verify_tls=$8, api_key_enc=COALESCE($9, api_key_enc), poll_interval_sec=$10,
             warn_pool_pct=$11, warn_disk_temp_c=$12, email_alerts=$13,
             raw_retention_hours=$14, rollup_bucket_minutes=$15, rollup_retention_days=$16,
             snmp_version=$17, community_enc=COALESCE($18, community_enc),
             v3_username=$19, v3_security_level=$20, v3_auth_protocol=$21,
             v3_auth_password_enc=COALESCE($22, v3_auth_password_enc), v3_priv_protocol=$23,
             v3_priv_password_enc=COALESCE($24, v3_priv_password_enc),
             updated_at=NOW()
           WHERE id=$25 AND tenant_id=$26 AND active=true
           RETURNING id, name, host, status""",
        *_vals(body), nid, tid)
    if not row:
        raise HTTPException(404, "NAS nije pronadjen")
    await log_event("nas.update", user_id=user["id"], username=user.get("username"),
                    tenant_id=tid, ip_address=_ip(req), resource_type="nas",
                    resource_id=nid, details={"name": body.name})
    return dict(row)


@router.delete("/{tid}/nas/{nid}")
async def delete_nas(tid: str, nid: str, req: Request, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, "perm_nas_manage")
    row = await fetchrow("DELETE FROM nas_devices WHERE id=$1 AND tenant_id=$2 RETURNING id, name", nid, tid)
    if not row:
        raise HTTPException(404, "NAS nije pronadjen")
    await log_event("nas.delete", user_id=user["id"], username=user.get("username"),
                    tenant_id=tid, ip_address=_ip(req), resource_type="nas",
                    resource_id=nid, details={"name": row["name"]})
    return {"ok": True}


@router.post("/{tid}/nas/{nid}/test")
async def refresh_nas(tid: str, nid: str, user=Depends(get_current_user)):
    """Osvezi odmah."""
    await check_tenant_perm(tid, user)
    ok = await fetchrow("SELECT 1 FROM nas_devices WHERE id=$1 AND tenant_id=$2 AND active=true", nid, tid)
    if not ok:
        raise HTTPException(404, "NAS nije pronadjen")
    from app.services.nas_poller import poll_nas_single
    await poll_nas_single(nid)
    row = await fetchrow(_LIST_SELECT + " WHERE n.id=$1", nid)
    return _row(row)

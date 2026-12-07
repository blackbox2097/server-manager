# app/routers/ups.py
# UPS uredjaji -- sopstvena kategorija (odluka 9.11.2026). Izvori: NUT,
# ViewPower, SNMP (7.12.2026). Obrazac preslikan iz network_devices.py;
# dozvola perm_ups_manage.
from fastapi import APIRouter, HTTPException, Depends, Request
from pydantic import BaseModel, field_validator
from app.database import fetch, fetchrow
from app.services.auth import get_current_user, check_tenant_perm
from app.services.crypto import encrypt
from app.services.audit import log_event
from app.services.bgtasks import create_bg_task

router = APIRouter(prefix="/api/tenants", tags=["ups"])


def _n(v): return None if v == "" else v
def _ip(req: Request) -> str | None: return req.client.host if req.client else None


class UpsIn(BaseModel):
    name: str
    host: str
    source: str = "nut"
    description: str | None = None
    location: str | None = None
    port: int = 3493
    deviceName: str = "ups"
    username: str | None = None
    password: str | None = None
    pollIntervalSec: int = 15
    rawRetentionHours: int = 72
    rollupBucketMinutes: int = 5
    rollupRetentionDays: int = 90
    # SNMP izvor -- ista polja kao kod mreznih uredjaja
    snmpVersion: str = "v2c"
    community: str | None = None
    v3Username: str | None = None
    v3SecurityLevel: str | None = None
    v3AuthProtocol: str | None = None
    v3AuthPassword: str | None = None
    v3PrivProtocol: str | None = None
    v3PrivPassword: str | None = None

    @field_validator("name", "host", "deviceName")
    @classmethod
    def not_empty(cls, v):
        if not v or not v.strip():
            raise ValueError("Polje je obavezno")
        return v.strip()

    @field_validator("port")
    @classmethod
    def check_port(cls, v):
        if not 1 <= v <= 65535:
            raise ValueError("Port mora biti 1-65535")
        return v

    @field_validator("pollIntervalSec")
    @classmethod
    def check_interval(cls, v):
        if v < 10:
            raise ValueError("Minimalni interval osvezavanja je 10 sekundi")
        return v


    @field_validator("source")
    @classmethod
    def check_source(cls, v):
        if v not in ("nut", "viewpower", "snmp"):
            raise ValueError("Izvor mora biti nut, viewpower ili snmp")
        return v

    @field_validator("snmpVersion")
    @classmethod
    def check_snmp_version(cls, v):
        if v not in ("v2c", "v3"):
            raise ValueError("snmpVersion mora biti v2c ili v3")
        return v


class UpsTestIn(BaseModel):
    host: str
    source: str = "nut"
    port: int = 3493
    deviceName: str = "ups"
    username: str | None = None
    password: str | None = None
    # SNMP; upsId (izmena) -> prazne tajne se uzimaju iz baze
    upsId: str | None = None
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


_LIST_SELECT = """
    SELECT u.id, u.name, u.description, u.location, u.source, u.host, u.port, u.device_name,
           u.username, (u.password_enc IS NOT NULL) AS has_password,
           u.snmp_version, (u.community_enc IS NOT NULL) AS has_community,
           u.v3_username, u.v3_security_level, u.v3_auth_protocol, u.v3_priv_protocol,
           u.poll_interval_sec, u.status, u.ups_status_raw, u.replace_battery,
           u.manufacturer, u.model, u.firmware, u.ups_type,
           u.last_seen_at, u.last_error, u.created_at,
           m.battery_charge, m.battery_runtime_sec, m.battery_voltage, m.load_percent,
           m.input_voltage, m.output_voltage, m.temperature, m.collected_at AS last_metric_at
    FROM ups_devices u
    LEFT JOIN LATERAL (
        SELECT battery_charge, battery_runtime_sec, battery_voltage, load_percent,
               input_voltage, output_voltage, temperature, collected_at
        FROM ups_metrics WHERE ups_id = u.id ORDER BY collected_at DESC LIMIT 1
    ) m ON true
"""


@router.get("/{tid}/ups")
async def list_ups(tid: str, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    rows = await fetch(_LIST_SELECT + " WHERE u.tenant_id=$1 AND u.active=true ORDER BY u.name", tid)
    return [dict(r) for r in rows]


@router.post("/{tid}/ups/test-connection")
async def test_ups_connection(tid: str, body: UpsTestIn, user=Depends(get_current_user)):
    """Proba konekcije PRE cuvanja (NUT / ViewPower / SNMP) -- podaci direktno iz forme."""
    await check_tenant_perm(tid, user, "perm_ups_manage")
    host, dev = body.host.strip(), body.deviceName.strip()
    try:
        if body.source == "snmp":
            from app.services.ups_snmp import fetch as snmp_fetch
            cols = dict(zip(
                ("snmp_version", "community_enc", "v3_username", "v3_security_level",
                 "v3_auth_protocol", "v3_auth_password_enc", "v3_priv_protocol", "v3_priv_password_enc"),
                _snmp_cols(body)))
            if body.upsId:
                old = await fetchrow(
                    "SELECT community_enc, v3_auth_password_enc, v3_priv_password_enc FROM ups_devices "
                    "WHERE id=$1 AND tenant_id=$2 AND active=true", body.upsId, tid)
                if old:
                    for k in ("community_enc", "v3_auth_password_enc", "v3_priv_password_enc"):
                        cols[k] = cols[k] or old[k]
            r = await snmp_fetch({"host": host, "port": body.port, "name": host, **cols})
            return {
                "ok": True, "varCount": len(r["raw_vars"]), "status": r["status"],
                "reason": r["reason"], "replaceBattery": r["replace_battery"],
                "upsStatusRaw": r["status_raw"], "profile": r["profile"],
                "manufacturer": r["identity"]["manufacturer"], "model": r["identity"]["model"],
            }
        if body.source == "viewpower":
            from app.services.viewpower import fetch as vp_fetch
            r = await vp_fetch({"host": host, "port": body.port, "device_name": dev})
            return {
                "ok": True, "varCount": len(r["raw_vars"]), "status": r["status"],
                "reason": r["reason"], "replaceBattery": r["replace_battery"],
                "upsStatusRaw": r["status_raw"], "manufacturer": None,
                "model": r["raw_vars"].get("viewpower.version"),
            }
        from app.services.nut import nut_list_vars, derive_status
        v = await nut_list_vars(host, body.port, dev, _n(body.username), _n(body.password))
    except Exception as e:
        raise HTTPException(502, str(e))
    status, replace_battery, reason = derive_status(v)
    return {
        "ok": True, "varCount": len(v), "status": status, "reason": reason,
        "replaceBattery": replace_battery, "upsStatusRaw": v.get("ups.status"),
        "manufacturer": v.get("device.mfr") or v.get("ups.mfr"),
        "model": v.get("device.model") or v.get("ups.model"),
    }


class UpsDiscoverIn(BaseModel):
    host: str
    port: int = 15178
    source: str = "viewpower"


@router.post("/{tid}/ups/discover")
async def discover_ups(tid: str, body: UpsDiscoverIn, user=Depends(get_current_user)):
    """Autodetekcija uredjaja na izvoru (ViewPower): spisak UPS-ova na racunaru,
    uz oznaku onih koji su vec dodati u ovom tenantu. Vidi viewpower.vp_discover."""
    await check_tenant_perm(tid, user, "perm_ups_manage")
    if body.source != "viewpower":
        raise HTTPException(400, "Autodetekcija je trenutno podrzana samo za ViewPower")
    from app.services.viewpower import vp_discover
    host = body.host.strip()
    try:
        res = await vp_discover(host, body.port)
    except Exception as e:
        raise HTTPException(502, str(e))
    if not res["devices"]:
        raise HTTPException(404, "ViewPower nije vratio nijedan UPS")
    rows = await fetch(
        "SELECT name, device_name FROM ups_devices WHERE tenant_id=$1 AND source='viewpower' "
        "AND host=$2 AND active=true", tid, host)
    existing = {r["device_name"]: r["name"] for r in rows}
    for dev in res["devices"]:
        dev["existing"] = existing.get(dev["deviceName"])
    return res


@router.get("/{tid}/ups/{uid}")
async def get_ups(tid: str, uid: str, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    row = await fetchrow(
        _LIST_SELECT.replace("u.created_at,",
            "u.created_at, u.raw_vars::text AS raw_vars_json, u.raw_retention_hours, "
            "u.rollup_bucket_minutes, u.rollup_retention_days,")
        + " WHERE u.id=$1 AND u.tenant_id=$2 AND u.active=true", uid, tid)
    if not row:
        raise HTTPException(404, "UPS nije pronadjen")
    return dict(row)


@router.post("/{tid}/ups", status_code=201)
async def create_ups(tid: str, req: Request, body: UpsIn, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, "perm_ups_manage")
    row = await fetchrow(
        """INSERT INTO ups_devices
             (tenant_id, name, description, location, host, port, device_name,
              username, password_enc, poll_interval_sec, raw_retention_hours,
              rollup_bucket_minutes, rollup_retention_days, created_by, source,
              snmp_version, community_enc, v3_username, v3_security_level,
              v3_auth_protocol, v3_auth_password_enc, v3_priv_protocol, v3_priv_password_enc)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,
                   $16,$17,$18,$19,$20,$21,$22,$23)
           RETURNING id, name, host, status, created_at""",
        tid, body.name, _n(body.description), _n(body.location), body.host, body.port,
        body.deviceName, _n(body.username),
        encrypt(body.password) if body.password else None,
        body.pollIntervalSec, body.rawRetentionHours, body.rollupBucketMinutes,
        body.rollupRetentionDays, user["id"], body.source, *_snmp_cols(body))
    await log_event("ups.create", user_id=user["id"], username=user.get("username"),
                    tenant_id=tid, ip_address=_ip(req), resource_type="ups",
                    resource_id=str(row["id"]), details={"name": body.name, "host": body.host})
    from app.services.ups_poller import poll_ups_single
    create_bg_task(poll_ups_single(str(row["id"])))  # prvi poll odmah, ne ceka 60s
    return dict(row)


@router.put("/{tid}/ups/{uid}")
async def update_ups(tid: str, uid: str, req: Request, body: UpsIn, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, "perm_ups_manage")
    row = await fetchrow(
        """UPDATE ups_devices SET
             name=$1, description=$2, location=$3, host=$4, port=$5, device_name=$6,
             username=$7, password_enc = COALESCE($8, password_enc),
             poll_interval_sec=$9, raw_retention_hours=$10, rollup_bucket_minutes=$11,
             rollup_retention_days=$12, source=$15,
             snmp_version=$16, community_enc = COALESCE($17, community_enc),
             v3_username=$18, v3_security_level=$19, v3_auth_protocol=$20,
             v3_auth_password_enc = COALESCE($21, v3_auth_password_enc),
             v3_priv_protocol=$22,
             v3_priv_password_enc = COALESCE($23, v3_priv_password_enc),
             updated_at=NOW()
           WHERE id=$13 AND tenant_id=$14 AND active=true
           RETURNING id, name, host, status""",
        body.name, _n(body.description), _n(body.location), body.host, body.port,
        body.deviceName, _n(body.username),
        encrypt(body.password) if body.password else None,
        body.pollIntervalSec, body.rawRetentionHours, body.rollupBucketMinutes,
        body.rollupRetentionDays, uid, tid, body.source, *_snmp_cols(body))
    if not row:
        raise HTTPException(404, "UPS nije pronadjen")
    await log_event("ups.update", user_id=user["id"], username=user.get("username"),
                    tenant_id=tid, ip_address=_ip(req), resource_type="ups",
                    resource_id=uid, details={"name": body.name})
    return dict(row)


@router.delete("/{tid}/ups/{uid}")
async def delete_ups(tid: str, uid: str, req: Request, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user, "perm_ups_manage")
    row = await fetchrow(
        "DELETE FROM ups_devices WHERE id=$1 AND tenant_id=$2 RETURNING id, name",
        uid, tid)
    if not row:
        raise HTTPException(404, "UPS nije pronadjen")
    await log_event("ups.delete", user_id=user["id"], username=user.get("username"),
                    tenant_id=tid, ip_address=_ip(req), resource_type="ups",
                    resource_id=uid, details={"name": row["name"]})
    return {"ok": True}


@router.post("/{tid}/ups/{uid}/test")
async def test_ups(tid: str, uid: str, user=Depends(get_current_user)):
    await check_tenant_perm(tid, user)
    row = await fetchrow("SELECT id FROM ups_devices WHERE id=$1 AND tenant_id=$2 AND active=true", uid, tid)
    if not row:
        raise HTTPException(404, "UPS nije pronadjen")
    from app.services.ups_poller import poll_ups_single
    try:
        await poll_ups_single(uid)
    except Exception as e:
        raise HTTPException(502, str(e))
    fresh = await fetchrow(
        "SELECT status, ups_status_raw, manufacturer, model, last_error FROM ups_devices WHERE id=$1", uid)
    return dict(fresh)
